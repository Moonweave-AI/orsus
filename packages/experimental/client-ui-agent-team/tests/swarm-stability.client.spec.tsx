// @vitest-environment jsdom
/** Regression suite for Swarm Observatory view stability, 1Hz store coalescing, anchored swimlanes, and observer/avatar guards. */

import { Profiler } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SessionListState, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { TeamProjection, TeamSpanId } from '@moonweaveai/orsus-experimental-agent-team/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import { createOrgSnapshotStore, sameOrgSnapshot, type OrgSnapshot } from '../src/client/org-swarm-store.ts'
import { synthesizeCrossSurfaceSwarmData } from '../src/client/swarm-data.ts'
import {
  DEFAULT_OBSERVATORY_UI_STATE,
  SwarmPage,
  type SwarmObservatoryUiState,
  type SwarmPageProps,
} from '../src/client/SwarmPage.tsx'

afterEach(() => {
  cleanup()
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
      { id: 'nova', kind: 'agent', name: 'Nova', status: 'active', model: 'claude-sonnet-4', state: 'working', perms: { '@moonweaveai/orsus-tool-fs': 'write' } },
      { id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active', model: 'gemini-2.5-pro', state: 'working', perms: { '@moonweaveai/orsus-tool-web': 'read' } },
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
      setSelectedRunId: (next) => { act(() => { uiStore.set({ ...uiStore.getSnapshot(), selectedRunId: next }) }) },
      setTab: (next) => { act(() => { uiStore.set({ ...uiStore.getSnapshot(), tab: next }) }) },
      openOrgPage: vi.fn(),
      openSession: vi.fn(),
      t,
    } as SwarmPageProps)

    const firstMount = render(<SwarmPage {...makeProps()} />)
    fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabMap'] }))
    expect(firstMount.container.querySelector('[data-active-view="map"]')).not.toBeNull()
    expect(uiStore.getSnapshot().selectedRunId).toBe(RUN_A)

    // Unmount and remount SwarmPage (simulates switching away to Messages and returning to Agent Cluster).
    firstMount.unmount()
    const secondMount = render(<SwarmPage {...makeProps()} />)
    expect(secondMount.container.querySelector('[data-active-view="map"]')).not.toBeNull()

    // Background update bumps Run Beta's updatedAt above Run Alpha -> Run Alpha stays pinned!
    act(() => {
      sessions.update((draft) => {
        draft.byId[RUN_B] = summary(RUN_B, 'Run Beta', 999_999)
      })
    })
    expect(uiStore.getSnapshot().selectedRunId).toBe(RUN_A)
    expect(secondMount.container.querySelector('[data-active-view="map"]')).not.toBeNull()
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
              ...({ customUnrelatedProjection: { seq: 42 } } as Record<string, unknown>),
            },
          },
          ['unrelated-chat' as SessionId]: {
            state: 'ready',
            error: null,
            values: { ...({ tokenUsage: { inputTokens: 1234, outputTokens: 567 } } as Record<string, unknown>) },
          },
        },
      })
      statuses.set(new Map([['unrelated-chat' as SessionId, { running: true, pendingInteraction: undefined, completionUnread: false }]]))
    })

    expect(onRender).not.toHaveBeenCalled()
  })
})

describe('projectGroupWaveEntry recorded start times & Swimlane stability', () => {
  it('puts a live activity on the timeline only with a recorded start, which updatedAt does not move', () => {
    const t0 = 1_700_000_500_000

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

    const untimed = synthesizeCrossSurfaceSwarmData(makeDynamicOrg(t0 + 100))
    expect(untimed[0]?.model.spans).toEqual([])
    expect(untimed[0]?.model.agents.map(agent => agent.displayName)).toEqual(['Nova'])

    const hostStartedAt = t0 - 4_000
    for (const updatedAt of [t0 + 25_000, t0 + 40_000]) {
      const timed = synthesizeCrossSurfaceSwarmData(makeDynamicOrg(updatedAt, hostStartedAt))
      expect(timed[0]?.model.spans[0]?.startMs).toBe(hostStartedAt)
      expect(timed[0]?.model.spans[0]?.durationMs).toBeUndefined()
    }
  })
})

describe('ResizeObserver equality guards & AgentAvatar mount stability', () => {

  it('keeps AgentAvatar Bot host mounted stably across live token reaction events', () => {
    vi.useFakeTimers()
    const { container } = render(<kit.AgentAvatar agentId="avatar-stable-1" name="Nova" live presence={false} />)
    const initialBotHost = container.querySelector('[data-bot-live="true"]')
    expect(initialBotHost).not.toBeNull()

    for (let i = 0; i < 4; i += 1) {
      act(() => {
        vi.advanceTimersByTime(300)
        kit.emitAgentEvent('avatar-stable-1', 'token')
      })
      expect(container.querySelector('[data-bot-live="true"]')).toBe(initialBotHost)
    }
  })
})
