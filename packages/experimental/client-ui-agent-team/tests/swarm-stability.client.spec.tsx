// @vitest-environment jsdom
/** Regression suite for Swarm Observatory view stability, 1Hz store coalescing, anchored swimlanes, and observer/avatar guards. */

import { Profiler } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { SessionListState, SessionSummary } from '@moonweaveai/cantilune-api-session-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/cantilune-client-ui-session/client'
import type { TeamProjection, TeamSpanId } from '@moonweaveai/cantilune-experimental-agent-team/client'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import { en as commonEn } from '@moonweaveai/cantilune-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import {
  consumeSwarmWaveFocus,
  createOrgSnapshotStore,
  OPEN_SWARM_WAVE_EVENT,
  requestSwarmWaveFocus,
  sameOrgSnapshot,
  swarmWaveFocusStore,
  type OrgSnapshot,
} from '../src/client/org-swarm-store.ts'
import {
  deriveUnifiedSwarmModel,
  synthesizeCrossSurfaceSwarmData,
  type NormalizedSwarmSpan,
} from '../src/client/swarm-data.ts'
import { SwarmWorkbench } from '../src/client/SwarmWorkbench.tsx'
import {
  DEFAULT_OBSERVATORY_UI_STATE,
  SwarmPage,
  type SwarmObservatoryUiState,
  type SwarmPageProps,
} from '../src/client/SwarmPage.tsx'
import { AgentLanesView, packLaneSpans } from '../src/client/views/LiveFlowViews.tsx'
import { AgentGraphView } from '../src/client/views/TopologyCrewViews.tsx'
import { AgentOverlapMapView, MemoryGraphView } from '../src/client/views/ContextControlViews.tsx'

afterEach(() => {
  cleanup()
  swarmWaveFocusStore.set(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const t = makeTranslate(en, commonEn)
const RUN_A = 'run-a-sess' as SessionId
const RUN_B = 'run-b-sess' as SessionId
const WORKER_A = 'worker-a-sess' as SessionId
const WORKER_B = 'worker-b-sess' as SessionId

function makeOrgWithLiveGroup(now: number, label = 'Analyzing trace', partialText = 'hello'): OrgSnapshot {
  return {
    connected: true,
    people: [
      { id: 'owner-1', kind: 'human', name: 'Owner One', status: 'active', title: 'Lead' },
      { id: 'nova', kind: 'agent', name: 'Nova', status: 'active', model: 'claude-sonnet-4', state: 'working', perms: { '@moonweaveai/cantilune-tool-fs': 'write' } },
      { id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active', model: 'gemini-2.5-pro', state: 'working', perms: { '@moonweaveai/cantilune-tool-web': 'read' } },
    ],
    teams: [{ id: 'team-core', name: 'Core', purpose: 'Delivery', owner: 'owner-1' }],
    roles: [{ id: 'role-lead', name: 'Lead', team: 'team-core', desc: 'Lead', holder: 'nova' }],
    workSessions: [],
    groups: [
      {
        id: 'grp-live-1',
        name: 'Release War Room',
        kind: 'group',
        members: ['nova', 'atlas'],
        lead: 'nova',
        activeWave: {
          waveId: 'wave-live-1',
          label: 'Release verification',
          status: 'running',
          startedAt: now - 30_000,
          updatedAt: now,
          steps: [
            {
              stepId: 'step-1',
              assigneeId: 'nova',
              assigneeKind: 'agent',
              label,
              status: 'running',
              startMs: now - 30_000,
            },
          ],
        },
        liveActivities: [
          {
            id: 'act-atlas',
            actorId: 'atlas',
            label,
            status: 'running',
            startedAt: now - 20_000,
            updatedAt: now,
            ...({ partialText } as Record<string, unknown>),
          },
        ],
      },
    ],
    runs: [],
    goals: [],
  }
}

function makeTeam(leadId: SessionId, workerId: SessionId, label: string): TeamProjection {
  return {
    members: [
      { id: leadId, name: 'lead', role: 'lead', phase: 'active', residentId: 'nova', displayName: 'Nova' },
      { id: workerId, name: 'atlas', role: 'teammate', phase: 'active', residentId: 'atlas', displayName: 'Atlas' },
    ],
    tasks: [],
    spans: [
      {
        id: `span-${leadId}` as TeamSpanId,
        agentId: leadId,
        agentName: 'lead',
        kind: 'orchestrator',
        label,
        startMs: 1_700_000_000_000,
        endMs: 1_700_000_005_000,
        durationMs: 5_000,
        tokenIn: 200,
        tokenOut: 100,
        status: 'ok',
        depth: 0,
      },
    ],
  }
}

describe('swarmWaveFocusStore consume-once & non-Swimlane view pinning', () => {
  it('consumes each focus nonce once and ignores stale nonces', () => {
    const first = requestSwarmWaveFocus({ waveId: 'wave-1', groupId: 'grp-1' })
    const second = requestSwarmWaveFocus({ waveId: 'wave-2', groupId: 'grp-2' })
    expect(second.nonce).toBeGreaterThan(first.nonce)

    consumeSwarmWaveFocus(first.nonce)
    expect(swarmWaveFocusStore.getSnapshot()?.nonce).toBe(second.nonce)

    consumeSwarmWaveFocus(second.nonce)
    expect(swarmWaveFocusStore.getSnapshot()).toBeNull()
  })

  it('stays pinned to Topology, Crew, Context, and Control views across repeated live store updates after wave focus', () => {
    const baseNow = 1_700_000_100_000
    const model1 = deriveUnifiedSwarmModel({
      team: makeTeam(RUN_A, WORKER_A, 'Initial step'),
      org: makeOrgWithLiveGroup(baseNow, 'Step v1', 'tok-1'),
      activeRunCount: 1,
      t,
    })

    // Trigger a wave focus before mounting, just like Messages -> Swarm reverse jump.
    requestSwarmWaveFocus({ waveId: 'wave-live-1', groupId: 'grp-live-1' })

    const view = render(<SwarmWorkbench model={model1} t={t} initialView="org" />)
    // First mount applies the pending wave focus, switches to lanes, and consumes the focus store.
    expect(view.container.querySelector('[data-swarm-view="lanes"]')).not.toBeNull()
    expect(swarmWaveFocusStore.getSnapshot()).toBeNull()

    const targetViews: ReadonlyArray<{ readonly groupKey: 'group.topologyCrew' | 'group.contextControl'; readonly viewId: 'crew' | 'graph' | 'handoff' | 'memory' | 'queue' }> = [
      { groupKey: 'group.topologyCrew', viewId: 'crew' },
      { groupKey: 'group.topologyCrew', viewId: 'graph' },
      { groupKey: 'group.contextControl', viewId: 'handoff' },
      { groupKey: 'group.contextControl', viewId: 'memory' },
      { groupKey: 'group.contextControl', viewId: 'queue' },
    ]

    for (let step = 0; step < targetViews.length; step += 1) {
      const target = targetViews[step]!
      fireEvent.click(screen.getByRole('tab', { name: en[target.groupKey] }))
      fireEvent.click(screen.getByRole('button', { name: en[`view.${target.viewId}`] }))
      expect(view.container.querySelector(`[data-swarm-view="${target.viewId}"]`)).not.toBeNull()

      // Simulate 5 rapid live store updates arriving with new array references.
      for (let tick = 1; tick <= 5; tick += 1) {
        const nextModel = deriveUnifiedSwarmModel({
          team: makeTeam(RUN_A, WORKER_A, `Updated step ${step}-${tick}`),
          org: makeOrgWithLiveGroup(baseNow + tick * 200, `Live tick ${step}-${tick}`, `chunk-${tick}`),
          activeRunCount: 1,
          t,
        })
        view.rerender(<SwarmWorkbench model={nextModel} t={t} initialView="org" />)
        expect(view.container.querySelector(`[data-swarm-view="${target.viewId}"]`)).not.toBeNull()
        expect(view.container.querySelector('[data-swarm-view="lanes"]')).toBeNull()
      }
    }

    // A brand-new OPEN_SWARM_WAVE_EVENT with a fresh nonce DOES jump back to lanes once, then stays unlocked.
    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_SWARM_WAVE_EVENT, {
        detail: { waveId: 'wave-live-1', groupId: 'grp-live-1' },
      }))
    })
    expect(view.container.querySelector('[data-swarm-view="lanes"]')).not.toBeNull()
    expect(swarmWaveFocusStore.getSnapshot()).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: en['group.topologyCrew'] }))
    expect(view.container.querySelector('[data-swarm-view="crew"]')).not.toBeNull()
    const afterModel = deriveUnifiedSwarmModel({
      team: makeTeam(RUN_A, WORKER_A, 'Post-focus update'),
      org: makeOrgWithLiveGroup(baseNow + 5_000, 'Post-focus live', 'chunk-final'),
      activeRunCount: 1,
      t,
    })
    view.rerender(<SwarmWorkbench model={afterModel} t={t} initialView="org" />)
    expect(view.container.querySelector('[data-swarm-view="crew"]')).not.toBeNull()
  })

  it('persists activeView across SwarmPage unmount/remount tab switches and pins selectedRunId against re-sorting', () => {
    const teamA = makeTeam(RUN_A, WORKER_A, 'Run A task')
    const teamB = makeTeam(RUN_B, WORKER_B, 'Run B task')
    const summary = (id: SessionId, title: string, updatedAt: number): SessionSummary => ({
      id,
      displayTitle: title,
      updatedAt,
      running: true,
      retainedBy: {},
      blank: false,
    })

    const sessions = createSnapshotStore<SessionListState>({
      ids: [RUN_A, RUN_B],
      byId: {
        [RUN_A]: summary(RUN_A, 'Run Alpha', 200),
        [RUN_B]: summary(RUN_B, 'Run Beta', 100),
      },
      phase: 'ready',
      projectionsBySession: {
        [RUN_A]: { state: 'ready', error: null, values: { agentTeam: teamA } },
        [RUN_B]: { state: 'ready', error: null, values: { agentTeam: teamB } },
      },
    })
    const statuses = createSnapshotStore<SessionStatusSnapshot>(new Map())
    const orgStore = createSnapshotStore<OrgSnapshot>(makeOrgWithLiveGroup(1_700_000_100_000))
    const uiStore = createSnapshotStore<SwarmObservatoryUiState>(DEFAULT_OBSERVATORY_UI_STATE)

    const makeProps = (): SwarmPageProps => ({
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: bindSnapshotSelector(statuses),
      useOrg: bindSnapshotSelector(orgStore),
      useUi: bindSnapshotSelector(uiStore),
      setActiveView: (next) => { act(() => { uiStore.set({ ...uiStore.getSnapshot(), activeView: next }) }) },
      setActiveEntryId: (next) => { act(() => { uiStore.set({ ...uiStore.getSnapshot(), activeEntryId: next }) }) },
      setSelectedRunId: (next) => { act(() => { uiStore.set({ ...uiStore.getSnapshot(), selectedRunId: next }) }) },
      createSwarmSession: vi.fn().mockResolvedValue(undefined),
      openOrgPage: vi.fn(),
      openSession: vi.fn(),
      t,
    } as SwarmPageProps)

    const firstMount = render(<SwarmPage {...makeProps()} />)
    // Switch to Graph view under Topology & Crew.
    fireEvent.click(screen.getByRole('tab', { name: en['group.topologyCrew'] }))
    fireEvent.click(screen.getByRole('button', { name: en['view.graph'] }))
    expect(firstMount.container.querySelector('[data-swarm-view="graph"]')).not.toBeNull()
    expect(uiStore.getSnapshot().selectedRunId).toBe(RUN_A)

    // Unmount and remount SwarmPage (simulates switching away to Messages and returning to Agent Cluster).
    firstMount.unmount()
    const secondMount = render(<SwarmPage {...makeProps()} />)
    expect(secondMount.container.querySelector('[data-swarm-view="graph"]')).not.toBeNull()

    // Background update bumps Run Beta's updatedAt above Run Alpha -> Run Alpha stays pinned!
    act(() => {
      sessions.update((draft) => {
        draft.byId[RUN_B] = summary(RUN_B, 'Run Beta', 999_999)
      })
    })
    expect(uiStore.getSnapshot().selectedRunId).toBe(RUN_A)
    expect(secondMount.container.querySelector('[data-swarm-view="graph"]')).not.toBeNull()
  })
})

describe('createOrgSnapshotStore volatile filtering, 1Hz coalescing, and narrow SwarmPage selectors', () => {
  it('suppresses volatile partialText/updatedAt updates and coalesces non-structural live refreshes to 1Hz', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_700_000_000_000))

    const ctx = new Context()
    const emptyItems: readonly never[] = []
    let currentState = {
      link: 'live',
      kinds: {
        person: { items: emptyItems },
        team: { items: emptyItems },
        role: { items: emptyItems },
        session: { items: emptyItems },
        group: {
          items: [
            {
              id: 'grp-stream',
              name: 'Stream Group',
              activeWave: { waveId: 'w-1', status: 'running', startedAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 },
              liveActivities: [
                {
                  id: 'act-1',
                  actorId: 'nova',
                  status: 'running',
                  startedAt: 1_700_000_000_000,
                  updatedAt: 1_700_000_000_000,
                  currentToolLabel: 'read_file',
                  partialText: 'chunk-0',
                },
              ],
            },
          ],
        },
        run: { items: emptyItems },
        goal: { items: emptyItems },
      },
    }

    const listeners = new Set<() => void>()
    const emit = (): void => { for (const fn of listeners) fn() }
    const wsMock = {
      getSnapshot: () => currentState,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => { listeners.delete(fn) }
      },
    }

    const orgStore = createOrgSnapshotStore(ctx)
    const onStoreChange = vi.fn()
    orgStore.subscribe(onStoreChange)

    ctx.provide('workspaceStore' as never, wsMock as never)
    await Promise.resolve()
    expect(onStoreChange).toHaveBeenCalledTimes(1)
    onStoreChange.mockClear()

    // 1. Ten 120ms token-stream updates mutating ONLY partialText and updatedAt -> ZERO store emits.
    for (let i = 1; i <= 10; i += 1) {
      vi.advanceTimersByTime(120)
      currentState = {
        ...currentState,
        kinds: {
          ...currentState.kinds,
          group: {
            items: [
              {
                id: 'grp-stream',
                name: 'Stream Group',
                activeWave: { waveId: 'w-1', status: 'running', startedAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 + i * 120 },
                liveActivities: [
                  {
                    id: 'act-1',
                    actorId: 'nova',
                    status: 'running',
                    startedAt: 1_700_000_000_000,
                    updatedAt: 1_700_000_000_000 + i * 120,
                    currentToolLabel: 'read_file',
                    partialText: `chunk-${i}`,
                  },
                ],
              },
            ],
          },
        },
      }
      emit()
    }
    expect(onStoreChange).not.toHaveBeenCalled()

    // 2. Rapid non-structural live label changes within 1000ms coalesce to at most 1Hz.
    currentState = {
      ...currentState,
      kinds: {
        ...currentState.kinds,
        group: {
          items: [
            {
              id: 'grp-stream',
              name: 'Stream Group',
              activeWave: { waveId: 'w-1', status: 'running', startedAt: 1_700_000_000_000, updatedAt: 1_700_000_000_500 },
              liveActivities: [{ id: 'act-1', actorId: 'nova', status: 'running', startedAt: 1_700_000_000_000, updatedAt: 1_700_000_000_500, currentToolLabel: 'grep_1', partialText: '' }],
            },
          ],
        },
      },
    }
    emit()
    expect(onStoreChange).toHaveBeenCalledTimes(1)

    for (let i = 2; i <= 5; i += 1) {
      vi.advanceTimersByTime(120)
      currentState = {
        ...currentState,
        kinds: {
          ...currentState.kinds,
          group: {
            items: [
              {
                id: 'grp-stream',
                name: 'Stream Group',
                activeWave: { waveId: 'w-1', status: 'running', startedAt: 1_700_000_000_000, updatedAt: 1_700_000_000_500 + i * 120 },
                liveActivities: [{ id: 'act-1', actorId: 'nova', status: 'running', startedAt: 1_700_000_000_000, updatedAt: 1_700_000_000_500 + i * 120, currentToolLabel: `grep_${i}`, partialText: '' }],
              },
            ],
          },
        },
      }
      emit()
    }
    // Still throttled inside the 1000ms window.
    expect(onStoreChange).toHaveBeenCalledTimes(1)

    // Advancing past the 1000ms coalesce window flushes the latest value once.
    vi.advanceTimersByTime(600)
    expect(onStoreChange).toHaveBeenCalledTimes(2)
    expect(orgStore.getSnapshot().groups?.[0]?.liveActivities?.[0]?.currentToolLabel).toBe('grep_5')

    // 3. Structural change (wave status flips to ok) flushes immediately without waiting for 1000ms.
    currentState = {
      ...currentState,
      kinds: {
        ...currentState.kinds,
        group: {
          items: [
            {
              id: 'grp-stream',
              name: 'Stream Group',
              activeWave: { waveId: 'w-1', status: 'ok', startedAt: 1_700_000_000_000, updatedAt: 1_700_000_002_000 },
              liveActivities: [],
            },
          ],
        },
      },
    }
    emit()
    expect(onStoreChange).toHaveBeenCalledTimes(3)
    expect(sameOrgSnapshot(orgStore.getSnapshot(), orgStore.getSnapshot())).toBe(true)
  })

  it('does not re-render SwarmPage when unrelated session projections or tokenUsage update', () => {
    const teamA = makeTeam(RUN_A, WORKER_A, 'Run A task')
    const sessions = createSnapshotStore<SessionListState>({
      ids: [RUN_A],
      byId: {
        [RUN_A]: { id: RUN_A, displayTitle: 'Run A', updatedAt: 100, running: true, retainedBy: {}, blank: false },
      },
      phase: 'ready',
      projectionsBySession: {
        [RUN_A]: { state: 'ready', error: null, values: { agentTeam: teamA } },
      },
    })
    const statuses = createSnapshotStore<SessionStatusSnapshot>(new Map())
    const orgStore = createSnapshotStore<OrgSnapshot>(makeOrgWithLiveGroup(1_700_000_100_000))
    const onRender = vi.fn()

    const props = {
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: bindSnapshotSelector(statuses),
      useOrg: bindSnapshotSelector(orgStore),
      createSwarmSession: vi.fn().mockResolvedValue(undefined),
      openOrgPage: vi.fn(),
      openSession: vi.fn(),
      t,
    } as SwarmPageProps

    render(<Profiler id="swarm-page" onRender={onRender}><SwarmPage {...props} /></Profiler>)
    onRender.mockClear()

    act(() => {
      const current = sessions.getSnapshot()
      sessions.set({
        ...current,
        byId: {
          ...current.byId,
          [RUN_A]: { ...current.byId[RUN_A]!, updatedAt: 999_999 },
          ['unrelated-chat' as SessionId]: {
            id: 'unrelated-chat' as SessionId,
            displayTitle: 'Other Chat',
            updatedAt: 999_999,
            running: true,
            retainedBy: {},
            blank: false,
          },
        },
        projectionsBySession: {
          ...current.projectionsBySession,
          [RUN_A]: {
            state: 'ready',
            error: null,
            values: {
              agentTeam: teamA,
              ...({ tokenUsage: { inputTokens: 1234, outputTokens: 567 } } as Record<string, unknown>),
            },
          },
          ['unrelated-chat' as SessionId]: { state: 'ready', error: null, values: {} },
        },
      })
      statuses.set(new Map([['unrelated-chat' as SessionId, { running: true, pendingInteraction: undefined, completionUnread: false }]]))
    })

    expect(onRender).not.toHaveBeenCalled()
  })
})

describe('projectGroupWaveEntry anchored startMs & Swimlane stability', () => {
  it('keeps live activity startMs rock-solid anchored across repeated projections even when updatedAt moves and startedAt is absent', () => {
    vi.useFakeTimers()
    const t0 = 1_700_000_500_000
    vi.setSystemTime(new Date(t0))

    const makeDynamicOrg = (updatedAt: number, explicitStartedAt?: number): OrgSnapshot => ({
      connected: true,
      people: [{ id: 'nova', kind: 'agent', name: 'Nova', status: 'active' }],
      teams: [],
      roles: [],
      workSessions: [],
      groups: [
        {
          id: 'grp-anchor-test',
          name: 'Anchor Group',
          liveActivities: [
            {
              id: 'act-anchor-1',
              waveId: 'wave-anchor-1',
              actorId: 'nova',
              label: 'Streaming reply',
              status: 'running',
              updatedAt,
              ...explicitStartedAt === undefined ? {} : { startedAt: explicitStartedAt },
            },
          ],
        },
      ],
    })

    const first = synthesizeCrossSurfaceSwarmData(makeDynamicOrg(t0 + 100))
    const firstStart = first[0]?.model.spans[0]?.startMs
    expect(firstStart).toBe(t0)

    // Advance wall clock and act.updatedAt by 25 seconds -> startMs MUST NOT slide!
    vi.advanceTimersByTime(25_000)
    const second = synthesizeCrossSurfaceSwarmData(makeDynamicOrg(t0 + 25_000))
    expect(second[0]?.model.spans[0]?.startMs).toBe(firstStart)

    // When explicit startedAt is supplied by Host, it anchors directly to startedAt even as updatedAt moves.
    const hostStartedAt = t0 - 4_000
    const third = synthesizeCrossSurfaceSwarmData(makeDynamicOrg(t0 + 40_000, hostStartedAt))
    expect(third[0]?.model.spans[0]?.startMs).toBe(hostStartedAt)
  })

  it('packs sub-rows by real millisecond interval overlap so short bars never jump tracks as axis grows', () => {
    const spans: NormalizedSwarmSpan[] = [
      {
        id: 'sp-a' as TeamSpanId,
        agentId: 'nova',
        agentName: 'Nova',
        kind: 'worker',
        label: 'Short task A',
        startMs: 1_000,
        endMs: 3_000,
        durationMs: 2_000,
        tokenIn: 0,
        tokenOut: 0,
        status: 'ok',
        depth: 1,
      },
      {
        id: 'sp-b' as TeamSpanId,
        agentId: 'nova',
        agentName: 'Nova',
        kind: 'worker',
        label: 'Short task B',
        startMs: 4_000,
        endMs: 6_000,
        durationMs: 2_000,
        tokenIn: 0,
        tokenOut: 0,
        status: 'ok',
        depth: 1,
      },
    ]

    for (const axisSpanMs of [10_000, 60_000, 600_000]) {
      const packed = packLaneSpans(spans, 0, axisSpanMs, false)
      expect(packed.trackCount).toBe(1)
      expect(packed.items.map(item => item.rowTrack)).toEqual([0, 0])
    }
  })

  it('does not run a 1000ms timer when AgentLanesView is idle/completed and buckets live axisEndMs to 5s steps', () => {
    vi.useFakeTimers()
    const baseNow = 1_700_001_000_000
    vi.setSystemTime(new Date(baseNow))

    const completedModel = deriveUnifiedSwarmModel({
      team: makeTeam(RUN_A, WORKER_A, 'Done span'),
      org: makeOrgWithLiveGroup(baseNow),
      liveRunning: new Map([[RUN_A, false], [WORKER_A, false]]),
      activeRunCount: 0,
      t,
    })

    const onRender = vi.fn()
    render(<Profiler id="lanes-idle" onRender={onRender}><AgentLanesView model={completedModel} t={t} /></Profiler>)
    onRender.mockClear()

    act(() => { vi.advanceTimersByTime(15_000) })
    expect(onRender).not.toHaveBeenCalled()
  })
})

describe('ResizeObserver equality guards & AgentAvatar mount stability', () => {
  it('skips redundant re-renders in AgentGraphView, MemoryGraphView, and AgentOverlapMapView when ResizeObserver repeats identical rects', () => {
    const observers: StubResizeObserver[] = []
    class StubResizeObserver implements ResizeObserver {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
      constructor(readonly callback: ResizeObserverCallback) { observers.push(this) }
    }
    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.hasAttribute('data-graph-node') || this.hasAttribute('data-graph-tool')) {
        return { left: 100, right: 200, top: 80, bottom: 110, width: 100, height: 30, x: 100, y: 80, toJSON: () => ({}) }
      }
      if (this.hasAttribute('data-memory-item') || this.hasAttribute('data-overlap-left')) {
        return { left: 10, right: 120, top: 20, bottom: 60, width: 110, height: 40, x: 10, y: 20, toJSON: () => ({}) }
      }
      if (this.hasAttribute('data-memory-center') || this.hasAttribute('data-overlap-scope')) {
        return { left: 200, right: 360, top: 20, bottom: 60, width: 160, height: 40, x: 200, y: 20, toJSON: () => ({}) }
      }
      if (this.hasAttribute('data-memory-tool') || this.hasAttribute('data-overlap-right')) {
        return { left: 420, right: 540, top: 20, bottom: 60, width: 120, height: 40, x: 420, y: 20, toJSON: () => ({}) }
      }
      return { left: 0, right: 640, top: 0, bottom: 320, width: 640, height: 320, x: 0, y: 0, toJSON: () => ({}) }
    })

    const model = {
      ...deriveUnifiedSwarmModel({
        team: makeTeam(RUN_A, WORKER_A, 'Graph span'),
        org: makeOrgWithLiveGroup(1_700_000_100_000),
        activeRunCount: 1,
        t,
      }),
      scopeMatrix: [{ scope: 'packages/api', owners: ['Nova', 'Atlas'], taskIds: [], conflict: true }],
    }

    const graphRender = vi.fn()
    const memRender = vi.fn()
    const overlapRender = vi.fn()
    render(
      <>
        <Profiler id="graph" onRender={graphRender}><AgentGraphView model={model} t={t} /></Profiler>
        <Profiler id="memory" onRender={memRender}><MemoryGraphView model={model} t={t} /></Profiler>
        <Profiler id="overlap" onRender={overlapRender}><AgentOverlapMapView model={model} t={t} /></Profiler>
      </>,
    )
    graphRender.mockClear()
    memRender.mockClear()
    overlapRender.mockClear()

    act(() => {
      for (const obs of observers) obs.callback([], obs)
    })
    expect(graphRender).not.toHaveBeenCalled()
    expect(memRender).not.toHaveBeenCalled()
    expect(overlapRender).not.toHaveBeenCalled()
  })

  it('keeps AgentAvatar Bot host mounted stably across live token reaction events', () => {
    vi.useFakeTimers()
    const { container } = render(<lab.AgentAvatar agentId="avatar-stable-1" name="Nova" live presence={false} />)
    const initialBotHost = container.querySelector('[data-bot-live="true"]')
    expect(initialBotHost).not.toBeNull()

    for (let i = 0; i < 4; i += 1) {
      act(() => {
        vi.advanceTimersByTime(300)
        lab.emitAgentEvent('avatar-stable-1', 'token')
      })
      expect(container.querySelector('[data-bot-live="true"]')).toBe(initialBotHost)
    }
  })
})
