// @vitest-environment jsdom
/**
 * Agent cluster `Map` DAG tab, `Queue` drag/assign/priority/wait-reason tab,
 * and single grouped `Details` dialog covering all folded inspection views.
 */

import { Context } from '@moonweaveai/cordis'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionListState, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  TeamHandoffId, TeamInsightId, TeamProjection, TeamSpanId, TeamTaskId, TeamWaveId,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import { refusedActionText } from '../src/client/cluster-actions.ts'
import { createClusterPageController } from '../src/client/cluster-store.ts'
import { computeMapFitTransform } from '../src/client/ClusterMapView.tsx'
import { createOrgSnapshotStore, EMPTY_SWARM_SPACE_SCOPE, type SwarmSpaceScope } from '../src/client/org-swarm-store.ts'
import { createSwarmTimelineController } from '../src/client/swarm-timeline-store.ts'
import { SwarmPage, type SwarmPageProps } from '../src/client/SwarmPage.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const tEn = makeTranslate(en, commonEn)

const LEAD_ID = 'sess-coord-1' as SessionId
const NOVA_ID = 'sess-nova-2' as SessionId
const ATLAS_ID = 'sess-atlas-2' as SessionId

function buildMapQueueHarness({ freeText = false, steps = 0 }: { readonly freeText?: boolean; readonly steps?: number } = {}) {
  const ctx = new Context()
  const now = Date.now()
  const wsAct = vi.fn().mockResolvedValue({ ok: true, value: 'run-started-1' })
  const wsLoad = vi.fn().mockResolvedValue(undefined)
  const sendTurn = vi.fn().mockResolvedValue(undefined)
  const answerQuestion = vi.fn().mockResolvedValue({ ok: true, value: undefined })
  const loadRunDiff = vi.fn().mockResolvedValue({ insertions: 14, deletions: 3, files: [] } as const)

  const wsSnapshot = {
    link: 'live' as const,
    kinds: {
      person: {
        status: 'ready',
        items: [
          { id: 'nova', kind: 'agent', name: 'Nova', role: 'r-1', team: 't-1', status: 'active', perms: { '@moonweaveai/orsus-tool-fs': 'write' } },
          { id: 'atlas', kind: 'agent', name: 'Atlas', role: 'r-2', team: 't-1', status: 'active', perms: { '@moonweaveai/orsus-tool-shell': 'ask' } },
          { id: 'paused-bot', kind: 'agent', name: 'Relay', role: 'r-2', team: 't-1', status: 'active', paused: true },
        ],
      },
      team: { status: 'ready', items: [{ id: 't-1', name: 'Platform Squad', purpose: 'Core APIs' }] },
      role: { status: 'ready', items: [{ id: 'r-1', title: 'Architect' }, { id: 'r-2', title: 'Reviewer' }] },
      project: { status: 'ready', items: [{ id: 'p-1', name: 'Billing Revamp', status: 'active' }] },
      session: {
        status: 'ready',
        items: [
          { id: 'ws-1', agent: 'nova', sessionId: NOVA_ID, status: 'running', title: 'Implement billing graph' },
          { id: 'ws-2', agent: 'atlas', sessionId: ATLAS_ID, status: 'waiting', title: 'Confirm rollout region' },
        ],
      },
      run: { status: 'ready', items: [] },
      task: {
        status: 'ready',
        items: [
          { id: 'Q-active', title: 'Implement billing graph', status: 'progress', assignee: 'nova', project: 'p-1', prio: 1 },
          { id: 'Q-wait-q', title: 'Confirm rollout region', status: 'todo', assignee: 'atlas', project: 'p-1', prio: 1 },
          { id: 'Q-blocked', title: 'Cut production release', status: 'todo', assignee: 'nova', project: 'p-1', prio: 2, blocked: true, blockedBy: ['Q-active'] },
          { id: 'Q-paused', title: 'Backfill audit table', status: 'todo', assignee: 'paused-bot', project: 'p-1', prio: 3 },
          { id: 'Q-free', title: 'Write migration FAQ', status: 'backlog', assignee: null, project: 'p-1', prio: 4 },
          { id: 'Q-done', title: 'Bootstrap workspace', status: 'done', assignee: 'nova', project: 'p-1', prio: 3 },
        ],
      },
      inbox: { status: 'ready', items: [] },
      group: { status: 'ready', items: [] },
      goal: { status: 'ready', items: [] },
    },
  }

  ctx.provide('workspaceStore' as never, {
    getSnapshot: () => wsSnapshot,
    subscribe: () => () => undefined,
    load: wsLoad,
    act: wsAct,
  } as never)

  ctx.provide('sessions', {
    using: async (_id: SessionId, _opts: object, op: (ref: object) => Promise<unknown>) =>
      await op({ binding: { session: { prompt: sendTurn, cancel: vi.fn() } } }),
    create: vi.fn().mockResolvedValue(LEAD_ID),
  } as never)

  const remotes = {
    residentProfile: {
      listRoster: vi.fn().mockResolvedValue({ ok: true, value: { humans: [], canManage: true, agents: [] } }),
      agentActivity: vi.fn().mockResolvedValue({ ok: true, value: [] }),
    },
    harnessFleet: {
      listRuns: vi.fn().mockResolvedValue({
        runs: [{
          runId: 'fl-run-1',
          harnessId: 'claude',
          label: 'Nova',
          prompt: 'Billing revamp',
          cwd: '/repo',
          status: 'running',
          startedAt: now - 120_000,
          worktreeBranch: 'feat/billing',
          changedFiles: ['src/billing.ts'],
          pendingApprovals: [],
          telemetry: { costUsd: 0.4, inputTokens: 2000, outputTokens: 800 },
        }],
        fanOuts: [],
        budget: { totalCostUsd: 0, totalInputTokens: 0, totalOutputTokens: 0, activeRuns: 1 },
      }),
      listHarnesses: vi.fn().mockResolvedValue([
        { id: 'claude', displayName: 'Claude Code', health: 'ready', activeSlots: 1, maxSlots: 2 },
      ]),
      readRunDiff: loadRunDiff,
    },
    userQuestions: { answer: answerQuestion },
    agentTeamTimeline: {
      querySwarmTimeline: vi.fn().mockResolvedValue({ spans: [], handoffs: [], transitions: [], nextCursor: null }),
    },
  }
  for (const [name, service] of Object.entries(remotes)) ctx.provide(`remote.${name}` as never, service as never)
  ctx.provide('remote' as never, { agentTeamTimeline: remotes.agentTeamTimeline } as never)

  const orgStore = createOrgSnapshotStore(ctx, { deferPageKinds: true })
  const spaceScopeStore = createSnapshotStore<SwarmSpaceScope>(EMPTY_SWARM_SPACE_SCOPE)
  const timeline = createSwarmTimelineController(ctx, { lazy: true })
  const openSession = vi.fn()

  const controller = createClusterPageController(ctx, {
    orgStore,
    spaceScopeStore,
    timeline,
    createSwarmSession: vi.fn().mockResolvedValue(LEAD_ID),
    openSession,
    openOrgPage: vi.fn(),
    navigateSource: vi.fn(), configureAgent: vi.fn(), adoptAgent: vi.fn(), refusedText: result => refusedActionText(result, tEn),
  })

  const atlasQuestionExtras: Record<string, object> = {
    userQuestions: {
      active: [{
        callId: 'call-region-1',
        questions: [{ id: 'q-region', header: 'Region', question: 'Deploy EU or US first?', options: freeText ? [] : [{ label: 'EU-West', description: 'Frankfurt' }] }],
      }],
    },
  }
  const summary = (id: SessionId, displayTitle: string, running: boolean): SessionSummary => ({
    id, displayTitle, running, cwd: '/repo', updatedAt: now, blank: false, retainedBy: {},
  })

  const leadTeam: TeamProjection = {
    members: [
      { id: LEAD_ID, name: 'Coordinator', role: 'lead', phase: 'active' },
      { id: NOVA_ID, name: 'Nova', role: 'teammate', phase: 'active', residentId: 'nova' },
      { id: ATLAS_ID, name: 'Atlas', role: 'teammate', phase: 'active', residentId: 'atlas' },
    ],
    tasks: [
      {
        id: 'dag-1' as TeamTaskId, revision: 1, subject: 'Design schema', description: '',
        status: 'completed', ownerName: 'Nova', blockedBy: [], writeScopes: ['src/billing.ts'], ready: false, writeScopeWarnings: [],
      },
      {
        id: 'dag-2' as TeamTaskId, revision: 1, subject: 'Confirm rollout region', description: '',
        status: 'in_progress', ownerName: 'Atlas', blockedBy: ['dag-1' as TeamTaskId], writeScopes: ['src/billing.ts'], ready: false,
        writeScopeWarnings: ['overlap with dag-1'],
      },
      {
        id: 'dag-3' as TeamTaskId, revision: 1, subject: 'Deploy edge worker', description: '',
        status: 'pending', ownerName: 'Nova', blockedBy: ['dag-2' as TeamTaskId], writeScopes: [], ready: false, writeScopeWarnings: [],
      },
    ],
    waves: [{
      id: 'wave-1' as TeamWaveId, label: 'Billing Revamp Wave', status: 'running',
      taskIds: ['dag-1' as TeamTaskId, 'dag-2' as TeamTaskId, 'dag-3' as TeamTaskId],
      memberNames: ['Nova', 'Atlas'], parentAgent: 'Coordinator', startedAt: now - 300_000,
    }],
    spans: [
      {
        id: 'sp-root' as TeamSpanId, agentId: NOVA_ID, agentName: 'Nova', kind: 'worker', label: 'Schema synthesis',
        startMs: now - 240_000, endMs: now - 120_000, durationMs: 120_000, tokenIn: 800, tokenOut: 300, status: 'ok', depth: 0,
      },
      {
        id: 'sp-child' as TeamSpanId, parentSpanId: 'sp-root' as TeamSpanId, agentId: NOVA_ID, agentName: 'Nova', kind: 'tool',
        label: 'Validate foreign keys', startMs: now - 180_000, endMs: now - 130_000, durationMs: 50_000,
        tokenIn: 400, tokenOut: 120, status: 'ok', depth: 1,
      },
      ...Array.from({ length: steps }, (_, index) => ({
        id: `sp-more-${index}` as TeamSpanId, agentId: NOVA_ID, agentName: 'Nova', kind: 'tool' as const, label: `Step no. ${index}.`,
        startMs: now - 100_000 + index, endMs: now - 90_000 + index, durationMs: 10_000, tokenIn: 1, tokenOut: 1, status: 'ok' as const, depth: 0,
      })),
    ],
    handoffs: [{
      id: 'ho-map' as TeamHandoffId, fromAgent: 'Nova', toAgent: 'Atlas', timestamp: now - 90_000,
      packet: {
        objective: 'Schema ready for region sign-off', constraints: [], keyFacts: [], artifactPaths: ['db/billing.sql'],
        tokenBudget: 2500, compressionRatio: 0.85,
      },
    }],
    insights: [{
      id: 'ins-1' as TeamInsightId, key: 'stripe.idempotency', kind: 'decision', authorAgent: 'Nova',
      summary: 'Use idempotent Stripe webhook keys', confidence: 0.92, tags: [], linksTo: [], timestamp: now - 80_000, revision: 1,
    }],
  }

  const sessions = createSnapshotStore<SessionListState>({
    ids: [LEAD_ID, NOVA_ID, ATLAS_ID],
    byId: {
      [LEAD_ID]: summary(LEAD_ID, 'Billing Revamp Mission', true),
      [NOVA_ID]: summary(NOVA_ID, 'Nova worker', true),
      [ATLAS_ID]: summary(ATLAS_ID, 'Atlas verifier', false),
    },
    phase: 'ready',
    projectionsBySession: {
      [LEAD_ID]: { state: 'ready', error: null, values: { agentTeam: leadTeam } },
      [ATLAS_ID]: {
        state: 'ready',
        error: null,
        values: { ...atlasQuestionExtras },
      },
    },
  })
  const statuses = createSnapshotStore<SessionStatusSnapshot>(new Map())

  const props: SwarmPageProps = {
    useSessions: bindSnapshotSelector(sessions),
    useSessionStatus: bindSnapshotSelector(statuses),
    useCluster: bindSnapshotSelector(controller.store),
    clusterActions: controller.actions,
    harnessFleetActions: {
      refresh: () => Promise.resolve(undefined),
      loadRunDiff: async (runId) => {
        await loadRunDiff(runId)
        const cur = controller.store.getSnapshot()
        const nextDiffs = { ...cur.fleet.diffsByRunId, [runId]: { filesChanged: 1, insertions: 14, deletions: 3, files: [], patch: '' } }
        controller.store.set({ ...cur, fleet: { ...cur.fleet, diffsByRunId: nextDiffs } })
      },
    },
    openOrgPage: vi.fn(),
    openSession,
    t: tEn,
  } as SwarmPageProps

  return { props, controller, timeline, wsAct, sendTurn, answerQuestion, loadRunDiff, openSession }
}

describe('Agent cluster Map tab (left-to-right DAG, inline question, Change the plan, pan/zoom/fit/keyboard)', () => {
  it('computes left-to-right DAG layout, answers node questions inline, sends plan wishes, and supports pan/zoom/fit/keyboard', async () => {
    const h = buildMapQueueHarness()
    const { container } = render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })

    fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabMap'] }))
    const canvas = screen.getByRole('region', { name: en['cluster.mapAria'] })
    const nodes = Array.from(canvas.querySelectorAll<HTMLElement>('[data-map-node]'))
    expect(nodes.length).toBeGreaterThanOrEqual(3)

    // Left-to-right monotonic column coordinates (Design schema -> Confirm rollout region -> Deploy edge worker).
    const xs = nodes.map(n => Number.parseInt(n.style.left, 10))
    expect(xs.slice(0, 3)).toEqual([...new Set(xs.slice(0, 3))].toSorted((a, b) => a - b))

    // Inline question option on the waiting Map node calls remote.userQuestions.answer directly.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'EU-West' }))
      await Promise.resolve()
    })
    expect(h.answerQuestion).toHaveBeenCalledWith(
      ATLAS_ID,
      'call-region-1',
      { answers: [{ id: 'q-region', selected: ['EU-West'] }] },
    )

    // Keyboard navigation (`ArrowRight`, `+`, `-`, `0`, `Enter`) and pointer pan / Ctrl+wheel zoom.
    fireEvent.keyDown(canvas, { key: 'ArrowRight' })
    fireEvent.keyDown(canvas, { key: '+' })
    fireEvent.keyDown(canvas, { key: '-' })
    fireEvent.keyDown(canvas, { key: '0' })
    fireEvent.wheel(canvas, { deltaY: -100, ctrlKey: true })
    fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100 })
    fireEvent.pointerMove(canvas, { clientX: 140, clientY: 125 })
    fireEvent.pointerUp(canvas)
    expect(computeMapFitTransform([], 800, 500)).toEqual({ zoom: 1, pan: { x: 0, y: 0 } })

    // 'Change the plan' floating composer sends the wish to the coordinating session.
    const planInput = screen.getByLabelText(en['cluster.changePlanPlaceholder'])
    fireEvent.change(planInput, { target: { value: 'Add canary verification before deploy' } })
    await act(async () => {
      fireEvent.submit(planInput.closest('form')!)
      await Promise.resolve()
    })
    expect(h.sendTurn).toHaveBeenCalledWith([{ type: 'text', text: 'Add canary verification before deploy' }], 'steer')
    expect(container.querySelector('[data-map-composer]')).not.toBeNull()
  })

  it('pins the mission being typed for, keeps one draft per mission, and refuses a recipient outside it', async () => {
    const h = buildMapQueueHarness()
    render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabMap'] }))
    const field = () => screen.getByLabelText<HTMLInputElement>(en['cluster.changePlanPlaceholder'])
    expect(h.controller.store.getSnapshot().selectedMissionId).toBeNull()
    fireEvent.focus(field())
    const pinned = h.controller.store.getSnapshot().selectedMissionId
    expect(pinned).not.toBeNull()
    fireEvent.change(field(), { target: { value: 'Add a canary' } })

    act(() => { h.controller.actions.selectMission('wave:gone') })
    expect(field().value).toBe('')
    act(() => { h.controller.actions.selectMission(pinned) })
    expect(field().value).toBe('Add a canary')

    let sent: boolean | undefined
    await act(async () => {
      sent = await h.controller.actions.sendPlanWish(
        { id: 'm', title: 'M', iconKind: 'folder', agents: [], dependencies: [], doneSteps: 0, totalSteps: 0 } as never,
        'Add a canary', 'nova',
      )
    })
    expect(sent).toBe(false)
    expect(h.sendTurn).not.toHaveBeenCalled()
    expect(screen.getByText(en['cluster.targetNotInMission'])).toBeTruthy()
  })

  it('takes a written answer on the card of a question without choices, and a click in the field does nothing else', async () => {
    const h = buildMapQueueHarness({ freeText: true })
    render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabMap'] }))
    const card = screen.getByRole('region', { name: en['cluster.mapAria'] }).querySelector<HTMLElement>('[data-map-node] form')!
    const field = card.querySelector('input')!
    fireEvent.click(field)
    fireEvent.doubleClick(field)
    expect(h.openSession).not.toHaveBeenCalled()
    expect(h.controller.store.getSnapshot().selectedAgentId).toBeNull()
    fireEvent.change(field, { target: { value: 'EU first' } })
    await act(async () => { fireEvent.submit(card); await Promise.resolve() })
    expect(h.answerQuestion).toHaveBeenCalledWith(ATLAS_ID, 'call-region-1', { answers: [expect.objectContaining({ id: 'q-region' })] })
    expect(JSON.stringify(h.answerQuestion.mock.lastCall)).toContain('EU first')
  })

  it('sends the text to a named agent when no mission is shown', async () => {
    const h = buildMapQueueHarness()
    render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })
    fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabMap'] }))
    act(() => { h.controller.actions.selectMission('wave:gone') })
    const field = () => screen.getByLabelText<HTMLInputElement>(en['cluster.changePlanPlaceholder'])
    fireEvent.click(screen.getByRole('button', { name: en['cluster.allAgents'] }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Nova' }))
    fireEvent.change(field(), { target: { value: 'Look at the logs' } })
    await act(async () => { fireEvent.submit(field().closest('form')!); await Promise.resolve() })
    expect(h.sendTurn).toHaveBeenCalledTimes(1)
    expect(h.sendTurn.mock.calls[0]?.[0]).toEqual([{ type: 'text', text: 'Look at the logs' }])
    expect(screen.queryByText(en['cluster.targetNotInMission'])).toBeNull()
  })

  it('does not send a text twice when its field is left and shown again while it is on the way', async () => {
    const h = buildMapQueueHarness()
    render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })
    let arrive = (): void => undefined
    h.sendTurn.mockImplementationOnce(() => new Promise<void>((resolve) => { arrive = resolve }))
    const map = (): void => { fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabMap'] })) }
    const field = () => screen.getByLabelText<HTMLInputElement>(en['cluster.changePlanPlaceholder'])
    map()
    fireEvent.focus(field())
    fireEvent.change(field(), { target: { value: 'Add a canary' } })
    await act(async () => { fireEvent.submit(field().closest('form')!); await Promise.resolve() })
    fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabQueue'] }))
    map()
    expect(field().value).toBe('Add a canary')
    expect(field().disabled).toBe(true)
    await act(async () => { fireEvent.submit(field().closest('form')!); await Promise.resolve() })
    expect(h.sendTurn).toHaveBeenCalledTimes(1)
    await act(async () => { arrive(); await Promise.resolve() })
    await vi.waitFor(() => { expect(field().value).toBe('') })
    expect(field().disabled).toBe(false)
  })
})

describe('Agent cluster Queue tab & grouped Details dialog', () => {
  it('stays live when the shown stretch of time changes, and after a history window of Details is left', () => {
    const { controller, timeline } = buildMapQueueHarness()
    for (const window of ['15m', '4h', '24h'] as const) controller.actions.setZoomWindow(window)
    expect(controller.store.getSnapshot().zoomWindow).toBe('24h')
    expect(timeline.store.getSnapshot().preset).toBe('live')
    controller.actions.setDetailsSection('trace')
    timeline.setPreset('1h')
    controller.actions.setDetailsSection(null)
    expect(timeline.store.getSnapshot().preset).toBe('live')
  })

  it('shows the newest steps first, the earlier ones on request, and the changes the monitor read', async () => {
    const h = buildMapQueueHarness({ steps: 90 })
    const readDiff = vi.fn(async () => undefined as never)
    render(<SwarmPage {...h.props} harnessFleetActions={{ refresh: async () => {}, loadRunDiff: readDiff }} />)
    await act(async () => { await Promise.resolve() })
    act(() => { h.controller.actions.setDetailsSection('trace') })
    expect(screen.getByText('Step no. 89.')).toBeTruthy()
    expect(screen.queryByText('Step no. 0.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Show \d+ earlier steps$/ }))
    expect(screen.getByText('Step no. 0.')).toBeTruthy()

    act(() => { h.controller.actions.setDetailsSection('engines') })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['harness.runs.inspectDiff'] })); await Promise.resolve() })
    expect(screen.getByRole('alert').textContent).toBe(en['harness.runs.diffUnavailable'])
    readDiff.mockResolvedValue({ filesChanged: 1, insertions: 27, deletions: 5, files: [], patch: '' } as never)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['harness.runs.inspectDiff'] })); await Promise.resolve() })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).toContain('27')
  })

  it('supports drag & keyboard queue reorder, assign, priority, explicit wait reasons, quick start, and all 4 Details tabs', async () => {
    const h = buildMapQueueHarness()
    const { container } = render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })

    fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabQueue'] }))

    // Explicit wait reasons across waiting rows: question/approval, blocked dependency, paused agent, unassigned.
    const queueText = container.querySelector('[data-cluster-tab="queue"]')?.textContent ?? ''
    expect(queueText).toContain(en['cluster.agentWaits'].replace('{name}', 'Atlas'))
    expect(queueText).toContain(en['cluster.blockedBy'].replace('{ids}', 'Q-active'))
    expect(queueText).toContain(en['cluster.pausedState'])
    expect(queueText).toContain(en['unowned'])

    // Keyboard reorder (Alt+ArrowDown) and drag-and-drop reorder update waiting row sequence.
    const firstWaiting = container.querySelector<HTMLElement>('[data-queue-item="Q-wait-q"]')!
    const secondWaiting = container.querySelector<HTMLElement>('[data-queue-item="Q-blocked"]')!
    fireEvent.keyDown(firstWaiting, { key: 'ArrowDown', altKey: true })
    expect(h.controller.store.getSnapshot().queueOrder[0]).toBe('Q-blocked')
    await act(async () => { await Promise.resolve() })
    const ranks = ['Q-blocked', 'Q-wait-q', 'Q-paused', 'Q-free'].map((id, rank) => ({ id, rank }))
    expect(h.wsAct).toHaveBeenCalledWith('orderTasks', { ranks })
    // The stored ranks take over once the write settled.
    expect(h.controller.store.getSnapshot().queueOrder).toEqual([])

    fireEvent.dragStart(firstWaiting)
    fireEvent.dragOver(secondWaiting)
    fireEvent.drop(secondWaiting)
    expect(h.controller.store.getSnapshot().queueOrder).toContain('Q-wait-q')
    await act(async () => { await Promise.resolve() })

    // Priority menu -> updateTask({ patch: { prio: 1 } }), Assign -> updateTask({ patch: { assignee: 'nova' } }), Start -> startRun.
    const freeRow = container.querySelector<HTMLElement>('[data-queue-item="Q-free"]')!
    const freeButtons = freeRow.querySelectorAll<HTMLButtonElement>('button')
    fireEvent.click(freeButtons[0]!)
    fireEvent.click(screen.getByRole('menuitemradio', { name: en['cluster.prioUrgent'] }))
    expect(h.wsAct).toHaveBeenCalledWith('updateTask', { id: 'Q-free', patch: { prio: 1 } })

    fireEvent.click(freeButtons[1]!)
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Nova' }))
    expect(h.wsAct).toHaveBeenCalledWith('updateTask', { id: 'Q-free', patch: { assignee: 'nova' } })

    const pausedRow = container.querySelector<HTMLElement>('[data-queue-item="Q-paused"]')!
    const startBtn = Array.from(pausedRow.querySelectorAll('button')).find(b => b.textContent.includes(en['cluster.startTask']))!
    fireEvent.click(startBtn)
    expect(h.wsAct).toHaveBeenCalledWith('startRun', { task: 'Q-paused', agent: 'paused-bot' })

    // Completed section expands on click.
    fireEvent.click(screen.getByRole('button', { name: en['cluster.showAll'] }))
    expect(screen.getByText('Bootstrap workspace')).toBeTruthy()

    // Grouped Details menu -> all 4 sections reachable (`trace`, `context`, `governance`, `engines`).
    fireEvent.click(screen.getByRole('button', { name: en['cluster.detailsMenu'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['cluster.detailsTrace'] }))
    expect(screen.getByRole('dialog', { name: en['cluster.detailsMenu'] })).toBeTruthy()
    expect(screen.getByText('Schema synthesis')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['cluster.detailsContext'], 'u') }))
    expect(screen.getByText('Schema ready for region sign-off')).toBeTruthy()
    expect(screen.getByText('Use idempotent Stripe webhook keys')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['cluster.detailsGovernance'], 'u') }))
    expect(screen.getByText('src/billing.ts')).toBeTruthy()
    expect(screen.getByText('Platform Squad')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['cluster.detailsEngines'], 'u') }))
    expect(screen.getByText('Claude Code')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en['harness.runs.inspectDiff'] }))
      await Promise.resolve()
    })
    expect(h.loadRunDiff).toHaveBeenCalledWith('fl-run-1')
    expect(screen.getByText(/\+14/u)).toBeTruthy()
  })
})
