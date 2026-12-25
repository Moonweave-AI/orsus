// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { TeamProjection } from '@moonweaveai/orsus-experimental-agent-team/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import type { OrgSnapshot } from '../src/client/org-swarm-store.ts'
import { computeAdaptiveBucketMs, createSwarmTimelineController, type SwarmTimelineQueryResult } from '../src/client/swarm-timeline-store.ts'
import { SwarmPage, type SwarmPageProps } from '../src/client/SwarmPage.tsx'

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

describe('SwarmTimelineController answers that go wrong or come late', () => {
  async function connect(act: (input: Readonly<Record<string, unknown>>) => unknown, lazy = false) {
    const ctx = new Context()
    const controller = createSwarmTimelineController(ctx, { lazy })
    const query = vi.fn(async (_action: string, input: Readonly<Record<string, unknown>>) => act(input))
    ctx.provide('workspaceStore' as never, { act: query } as never)
    // The controller takes the store over right after this turn.
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    return { controller, query }
  }

  it('reports a refused query and clears the message with the next good answer', async () => {
    let refused: unknown = { ok: false, error: { message: 'space is closed' } }
    const { controller } = await connect(() => refused ?? { ok: true, value: makeHistoryResult() })
    await vi.waitFor(() => { expect(controller.store.getSnapshot().error).toBe('space is closed') })
    refused = { ok: false }
    await controller.refresh()
    expect(controller.store.getSnapshot()).toMatchObject({ error: 'querySwarmTimeline was refused', loading: false })
    refused = undefined
    await controller.refresh()
    expect(controller.store.getSnapshot().error).toBeNull()
    expect(controller.store.getSnapshot().spans).toHaveLength(2)
  })

  it('stops waiting when the page is left and reads again when it comes back', async () => {
    let answer: ((value: unknown) => void) | undefined
    const { controller, query } = await connect(() => new Promise((resolve) => { answer = resolve }), true)
    controller.setActive?.(true)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().loading).toBe(true) })
    controller.setActive?.(false)
    expect(controller.store.getSnapshot()).toMatchObject({ loading: false, loadingMore: false })
    answer?.({ ok: true, value: makeHistoryResult() })
    const before = query.mock.calls.length
    controller.setActive?.(true)
    await vi.waitFor(() => { expect(query.mock.calls.length).toBeGreaterThan(before) })
    answer?.({ ok: true, value: makeHistoryResult() })
    await vi.waitFor(() => { expect(controller.store.getSnapshot().spans).toHaveLength(2) })
    // Coming back with data on screen still asks for what happened in between.
    controller.setActive?.(false)
    const seen = query.mock.calls.length
    controller.setActive?.(true)
    await vi.waitFor(() => { expect(query.mock.calls.length).toBeGreaterThan(seen) })
  })

  it('keeps pages loaded by hand when live work refreshes the newest page', async () => {
    const older = { ...makeHistoryResult().spans[0]!, id: 'span-older', startMs: BASE_MS - 5_000 }
    const { controller, query } = await connect(input => ({
      ok: true,
      value: input['cursor'] === undefined ? makeHistoryResult() : makeHistoryResult({ spans: [older], nextCursor: 'cursor-page-3' }),
    }))
    await vi.waitFor(() => { expect(controller.store.getSnapshot().nextCursor).toBe('cursor-page-2') })
    await controller.loadMore()
    expect(controller.store.getSnapshot().spans).toHaveLength(3)
    query.mockClear()
    await controller.refresh()
    expect(query).toHaveBeenCalled()
    expect(controller.store.getSnapshot().spans.map(entry => entry.id)).toContain('span-older')
    expect(controller.store.getSnapshot().nextCursor).toBe('cursor-page-3')
    expect(query).toHaveBeenLastCalledWith('querySwarmTimeline', expect.objectContaining({ order: 'newest' }))
    // Another window starts from its own first page.
    controller.setPreset('1h')
    await vi.waitFor(() => { expect(controller.store.getSnapshot().spans).toHaveLength(2) })
  })
})

describe('SwarmTimelineController after a long absence', () => {
  it('starts again from the newest page when it no longer meets the loaded ones', async () => {
    const sample = makeHistoryResult().spans[0]!
    const full = (from: number) => Array.from({ length: 600 }, (_, i) => ({ ...sample, id: `span-${from + i}`, startMs: BASE_MS + from + i }))
    let newest = full(1_000)
    const ctx = new Context()
    const controller = createSwarmTimelineController(ctx)
    ctx.provide('workspaceStore' as never, {
      act: async (_action: string, input: Readonly<Record<string, unknown>>) => ({
        ok: true,
        value: input['cursor'] === undefined
          ? makeHistoryResult({ spans: newest, nextCursor: 'older' })
          : makeHistoryResult({ spans: full(400), nextCursor: null }),
      }),
    } as never)
    await vi.waitFor(() => { expect(controller.store.getSnapshot().spans).toHaveLength(600) })
    await controller.loadMore()
    expect(controller.store.getSnapshot()).toMatchObject({ nextCursor: null })
    expect(controller.store.getSnapshot().spans).toHaveLength(1_200)
    // Two new steps: the newest page overlaps, so everything stays.
    newest = full(1_002)
    await controller.refresh()
    expect(controller.store.getSnapshot().spans).toHaveLength(1_202)
    expect(controller.store.getSnapshot().nextCursor).toBeNull()
    // Thousands of new steps: keeping the old pages would hide the gap, so the newest page starts again.
    newest = full(9_000)
    await controller.refresh()
    expect(controller.store.getSnapshot().spans).toHaveLength(600)
    expect(controller.store.getSnapshot().nextCursor).toBe('older')
  })
})

describe('SwarmTimelineController with pages loaded by hand', () => {
  afterEach(() => { vi.useRealTimers() })

  const older = makeHistoryResult({ spans: [{ ...makeHistoryResult().spans[0]!, id: 'span-older', startMs: BASE_MS - 1_000 }], nextCursor: null })
  const connect = (answer: (input: Readonly<Record<string, unknown>>) => Promise<unknown>) => {
    const ctx = new Context()
    const controller = createSwarmTimelineController(ctx)
    const act = vi.fn((_action: string, input: Readonly<Record<string, unknown>>) => answer(input))
    ctx.provide('workspaceStore' as never, { act } as never)
    return { controller, act }
  }
  const ids = (controller: ReturnType<typeof createSwarmTimelineController>): readonly string[] =>
    controller.store.getSnapshot().spans.map(entry => entry.id)

  it('lets a live refresh wait for the page that is being loaded', async () => {
    vi.useFakeTimers()
    let release: (() => void) | undefined
    const { controller, act } = connect(input => input['cursor'] === undefined
      ? Promise.resolve({ ok: true, value: makeHistoryResult() })
      : new Promise((resolve) => { release = () => { resolve({ ok: true, value: older }) } }))
    await vi.advanceTimersByTimeAsync(10)
    const page = controller.loadMore()
    controller.notifyLiveWaveActivity()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(act).toHaveBeenCalledTimes(2)
    release?.()
    await page
    expect(ids(controller)).toContain('span-older')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(act).toHaveBeenCalledTimes(3)
    expect(ids(controller)).toContain('span-older')
  })

  it('keeps them in every range when the page is shown again, and drops them for a new range', async () => {
    vi.useFakeTimers()
    const { controller, act } = connect(async input => ({ ok: true, value: input['cursor'] === undefined ? makeHistoryResult() : older }))
    await vi.advanceTimersByTimeAsync(10)
    controller.setPreset('all')
    await vi.advanceTimersByTimeAsync(10)
    await controller.loadMore()
    controller.setActive?.(false)
    controller.setActive?.(true)
    await vi.advanceTimersByTimeAsync(10)
    expect(ids(controller)).toContain('span-older')

    const calls = act.mock.calls.length
    controller.setRange(BASE_MS, BASE_MS + 600_000)
    await controller.loadMore()
    expect(act).toHaveBeenCalledTimes(calls)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ids(controller)).not.toContain('span-older')
  })
})

describe('SwarmPage run names', () => {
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
      openOrgPage: vi.fn(),
      openSession: vi.fn(),
      t,
    } as SwarmPageProps

    render(<SwarmPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en['cluster.allTeams'] }))
    expect(screen.queryByText(/550e8400/u)).toBeNull()
    expect(screen.queryByText(/resident-deadbeef1234/u)).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'Release Readiness' })).toBeTruthy()
    expect(screen.getAllByRole('menuitemradio', { name: en['page.runSessionFallback'] })).toHaveLength(2)
  })
})
