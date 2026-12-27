// @vitest-environment jsdom
/**
 * Agent cluster `Live` view, visibility-gated store (`AbortSignal`), session projections,
 * detail panel actions, and loading / empty / error / offline / read-only / bilingual states.
 */

import { Context } from '@moonweaveai/cordis'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionListState, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TeamHandoffId, TeamProjection, TeamTaskId, TeamWaveId } from '@moonweaveai/orsus-experimental-agent-team/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { en, zh } from '../src/client/locales.ts'
import { refusedActionText } from '../src/client/cluster-actions.ts'
import { createClusterPageController } from '../src/client/cluster-store.ts'
import { createOrgSnapshotStore, EMPTY_SWARM_SPACE_SCOPE, type SwarmSpaceScope } from '../src/client/org-swarm-store.ts'
import { createSwarmTimelineController } from '../src/client/swarm-timeline-store.ts'
import type { HarnessFleetPendingApproval, HarnessFleetStreamEvent } from '../src/client/harness-fleet-store.ts'
import { SwarmPage, type SwarmPageProps } from '../src/client/SwarmPage.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const tEn = makeTranslate(en, commonEn)
const tZh = makeTranslate(zh, commonZh)

const SESS_LEAD = 'sess-lead-1' as SessionId
const SESS_NOVA = 'sess-nova-1' as SessionId
const SESS_ATLAS = 'sess-atlas-1' as SessionId

/** The Host's answer to `querySwarmWork`: one item per invocation, as the Host assembles them. */
function workAnswer(items: readonly object[] = []) {
  return { ok: true, value: { spaceId: 's', items, truncated: false, pending: false, refreshMs: 4_000 } }
}

function workItem(id: string, agentId: string, state: 'running' | 'waiting' | 'done', title: string, endMs: number, sessionId?: string) {
  return {
    id, kind: 'task', title, agentId, agentName: '', state, updatedAt: endMs, toolCalls: 0,
    ...(sessionId === undefined ? {} : { sessionId }),
    runs: [{ id, startMs: endMs - 60_000, status: state === 'done' ? 'done' : 'running', ...(state === 'done' ? { endMs } : {}) }],
  }
}

function buildClusterHarness(options?: {
  readonly link?: 'live' | 'reconnecting' | 'closed'
  readonly personLoading?: boolean
  readonly remoteError?: string
  readonly guestSelf?: boolean
  readonly locale?: 'en' | 'zh'
  /** Live updates sent as soon as the page listens. */
  readonly fleetFrames?: readonly HarnessFleetStreamEvent[]
}) {
  const ctx = new Context()
  const now = Date.now()
  const wsLoad = vi.fn().mockResolvedValue(undefined)
  const work = () => workAnswer([
    workItem('run:run-nova', 'nova', 'running', 'Write payment migration', now, SESS_NOVA),
    workItem('session:atlas', 'atlas', 'waiting', 'Approve schema push', now, SESS_ATLAS),
    ...Array.from({ length: 5 }, (_, idx) => workItem(
      `run:run-done-${idx}`, idx % 2 === 0 ? 'nova' : 'sage', 'done', `Finished deliverable ${idx + 1}`, now - (idx + 1) * 1_000)),
  ])
  const wsAct = vi.fn().mockImplementation(async (action: string) => {
    if (action === 'querySwarmWork') return work()
    if (action === 'startRun') return { ok: true, value: 'run-new-1' }
    return { ok: true, value: undefined }
  })
  const answerQuestion = vi.fn().mockResolvedValue({ ok: true, value: undefined })
  const abortSession = vi.fn().mockResolvedValue(undefined)
  const sendTurn = vi.fn().mockResolvedValue(undefined)
  const setPaused = vi.fn().mockResolvedValue({
    ok: true,
    value: {
      canManage: true,
      agents: [{ residentId: 'nova', name: 'Nova', paused: true, frozen: false, dailySpendUsd: 1.42, dailyBudgetUsd: 5 }],
    },
  })
  const openThread = vi.fn().mockResolvedValue({ ok: true, value: { sessionId: SESS_NOVA } })
  const capturedSignals: AbortSignal[] = []

  const listRoster = vi.fn().mockImplementation(async (sig?: AbortSignal) => {
    if (sig !== undefined) capturedSignals.push(sig)
    if (options?.remoteError !== undefined) throw new Error(options.remoteError)
    return {
      ok: true,
      value: {
        humans: [],
        canManage: !options?.guestSelf,
        agents: [
          { residentId: 'nova', name: 'Nova', status: 'active', revision: 1, roles: [], model: 'claude-sonnet-4-6', paused: false, frozen: false, dailySpendUsd: 1.42, dailyBudgetUsd: 5 },
          { residentId: 'atlas', name: 'Atlas', status: 'active', revision: 1, roles: [], model: 'claude-opus-4-6', paused: false, frozen: false, dailySpendUsd: 0.85, dailyBudgetUsd: 5 },
          { residentId: 'sage', name: 'Sage', status: 'active', revision: 1, roles: [], model: 'claude-haiku-4-5', paused: false, frozen: false },
        ],
      },
    }
  })

  const agentActivity = vi.fn().mockImplementation(async (sig?: AbortSignal) => {
    if (sig !== undefined) capturedSignals.push(sig)
    return {
      ok: true,
      value: [
        { residentId: 'nova', state: 'working' as const, sessionId: SESS_NOVA, task: { runId: 'run-nova', taskId: 'T-1', title: 'Write payment migration' } },
        { residentId: 'atlas', state: 'working' as const, sessionId: SESS_ATLAS, task: { runId: 'run-atlas', taskId: 'T-2', title: 'Verify auth webhook' } },
        { residentId: 'sage', state: 'idle' as const },
      ],
    }
  })

  const listFleetSnapshot = vi.fn().mockImplementation(async (sig?: AbortSignal) => {
    if (sig !== undefined) capturedSignals.push(sig)
    return {
      runs: [{
        runId: 'fleet-1', harnessId: 'codex', label: 'Nova', prompt: 'Run payment migration', cwd: '/repo/payments',
        status: 'running', startedAt: now - 300_000, sessionId: SESS_NOVA, worktreeBranch: 'feat/payments',
        outputPreview: '$ pnpm test payments\n✓ 18 passed', changedFiles: ['src/pay.ts'], pendingApprovals: [],
        telemetry: { costUsd: 1.42, inputTokens: 12_400, outputTokens: 3_100, totalTokens: 15_500 },
      }],
      fanOuts: [],
      budget: { totalCostUsd: 0, totalInputTokens: 0, totalOutputTokens: 0, activeRuns: 1 },
    }
  })
  const listHarnesses = vi.fn().mockImplementation(async (sig?: AbortSignal) => {
    if (sig !== undefined) capturedSignals.push(sig)
    return [{ id: 'codex', displayName: 'Codex CLI', health: 'ready', activeSlots: 1, maxSlots: 2 }]
  })

  const querySwarmTimeline = vi.fn().mockImplementation(async (_req: unknown, callOpts?: { readonly signal?: AbortSignal }) => {
    if (callOpts?.signal !== undefined) capturedSignals.push(callOpts.signal)
    return { spans: [], handoffs: [], transitions: [], nextCursor: null }
  })

  const wsSnapshot = {
    link: options?.link ?? 'live',
    kinds: {
      person: {
        status: options?.personLoading ? 'loading' : 'ready',
        items: options?.personLoading
          ? []
          : [
            ...(options?.guestSelf ? [{ id: 'me', kind: 'human', name: 'Guest', self: true, spaceRole: 'guest' }] : []),
            { id: 'nova', kind: 'agent', name: 'Nova', role: 'r-eng', team: 'team-pay', status: 'active' },
            { id: 'atlas', kind: 'agent', name: 'Atlas', role: 'r-qa', team: 'team-pay', status: 'active' },
            { id: 'sage', kind: 'agent', name: 'Sage', role: 'r-docs', team: 'team-pay', status: 'active', duties: [{ id: 'd1', text: 'Refresh changelog', on: true }] },
          ],
      },
      team: { status: 'ready', items: [{ id: 'team-pay', name: 'Payments', purpose: 'Checkout & billing' }] },
      role: { status: 'ready', items: [{ id: 'r-eng', title: 'Backend Engineer' }, { id: 'r-qa', title: 'Verifier' }, { id: 'r-docs', title: 'Writer' }] },
      project: { status: 'ready', items: [{ id: 'proj-pay', name: 'Stripe v2 rollout', status: 'active' }] },
      session: {
        status: 'ready',
        items: [
          { id: 'ws-nova', agent: 'nova', sessionId: SESS_NOVA, status: 'running', title: 'Write payment migration' },
          { id: 'ws-atlas', agent: 'atlas', sessionId: SESS_ATLAS, status: 'waiting', title: 'Approve schema push' },
        ],
      },
      run: {
        status: 'ready',
        items: [
          { id: 'run-nova', agent: 'nova', session: SESS_NOVA, project: 'proj-pay', status: 'running', title: 'Write payment migration', startedAt: now - 540_000 },
          ...Array.from({ length: 5 }, (_, idx) => ({
            id: `run-done-${idx}`, agent: idx % 2 === 0 ? 'nova' : 'sage', session: SESS_NOVA, project: 'proj-pay',
            status: 'succeeded' as const, title: `Finished deliverable ${idx + 1}`, endedAt: now - (idx + 1) * 60_000,
            result: idx === 0
              ? { summary: '+ export const charge = true\n- export const legacy = false', files: ['src/charge.ts'] }
              : idx === 1 ? { tests: { passed: 24, failed: 0, command: 'vitest' } } : { summary: '# Release Guide\nUpdated webhook verification steps.' },
          })),
        ],
      },
      task: {
        status: 'ready',
        items: [
          { id: 'T-1', title: 'Write payment migration', status: 'progress', assignee: 'nova', project: 'proj-pay', prio: 1 },
          { id: 'T-2', title: 'Verify auth webhook', status: 'todo', assignee: 'atlas', project: 'proj-pay', prio: 2 },
        ],
      },
      inbox: {
        status: 'ready',
        items: [{
          id: 'inb-atlas', kind: 'approval' as const, status: 'open' as const, agent: 'atlas',
          title: 'Push schema migration to staging?', body: 'db/004_stripe.sql',
        }],
      },
      group: { status: 'ready', items: [] },
      goal: { status: 'ready', items: [] },
    },
  }

  ctx.provide('workspaceStore' as never, { getSnapshot: () => wsSnapshot, subscribe: () => () => undefined, load: wsLoad, act: wsAct } as never)
  ctx.provide('sessions', {
    using: async (_id: SessionId, _opts: object, op: (ref: object) => Promise<unknown>) =>
      await op({ binding: { session: { prompt: sendTurn, cancel: abortSession } } }),
    create: vi.fn().mockResolvedValue(SESS_LEAD),
  } as never)

  const remotes = {
    residentProfile: { listRoster, agentActivity, setPaused, openThread },
    harnessFleet: {
      listRuns: listFleetSnapshot,
      listHarnesses,
      watchFleet: async function* (sig?: AbortSignal) {
        if (sig !== undefined) capturedSignals.push(sig)
        yield* options?.fleetFrames ?? []
        await new Promise<void>((resolve) => { sig?.addEventListener('abort', () => { resolve() }, { once: true }) })
      },
    },
    userQuestions: { answer: answerQuestion },
    agentTeamTimeline: { querySwarmTimeline },
  }
  for (const [name, service] of Object.entries(remotes)) ctx.provide(`remote.${name}` as never, service as never)
  ctx.provide('remote' as never, { agentTeamTimeline: remotes.agentTeamTimeline } as never)

  const orgStore = createOrgSnapshotStore(ctx, { deferPageKinds: true })
  const spaceScopeStore = createSnapshotStore<SwarmSpaceScope>(EMPTY_SWARM_SPACE_SCOPE)
  const timeline = createSwarmTimelineController(ctx, { lazy: true })
  const createSwarmSession = vi.fn().mockResolvedValue(SESS_LEAD)
  const openSession = vi.fn()
  const openOrgPage = vi.fn()

  const controller = createClusterPageController(ctx, {
    orgStore, spaceScopeStore, timeline, createSwarmSession, openSession, openOrgPage, navigateSource: vi.fn(),
    configureAgent: vi.fn(), adoptAgent: vi.fn(),
    refusedText: result => refusedActionText(result, tEn),
  })
  const novaExtras: Record<string, object> = {
    tokenUsage: { uncachedInputTokens: 12_400, outputTokens: 3_100, cacheReadTokens: 1_500, cacheWriteTokens: 0 },
    contextPressure: { projectedTokens: 48_000, contextWindow: 200_000 },
    sessionStats: { turns: 4, steps: 9, llmMs: 4200, toolMs: 1800 },
    todos: [
      { content: 'Generate Stripe migration SQL', status: 'completed' },
      { content: 'Run payment unit suite', status: 'in_progress' },
      { content: 'Publish rollout checklist', status: 'pending' },
    ],
  }
  const atlasExtras: Record<string, object> = {
    userQuestions: {
      active: [{
        callId: 'uq-1',
        questions: [{ id: 'q-db', header: 'Env', question: 'Which staging DB?', options: [{ label: 'staging-eu', description: 'EU replica' }] }],
      }],
    },
  }
  const summary = (id: SessionId, displayTitle: string, running: boolean, cwd: string): SessionSummary => ({
    id, displayTitle, running, cwd, updatedAt: now, blank: false, retainedBy: {},
  })
  const leadTeam: TeamProjection = {
    members: [
      { id: SESS_LEAD, name: 'Lead', role: 'lead', phase: 'active' },
      { id: SESS_NOVA, name: 'Nova', role: 'teammate', phase: 'active', residentId: 'nova' },
      { id: SESS_ATLAS, name: 'Atlas', role: 'teammate', phase: 'active', residentId: 'atlas' },
    ],
    tasks: [
      {
        id: 'st-1' as TeamTaskId, revision: 1, subject: 'Draft SQL migration', description: '',
        status: 'completed', ownerName: 'Nova', blockedBy: [], writeScopes: ['db/004_stripe.sql'], ready: false, writeScopeWarnings: [],
      },
      {
        id: 'st-2' as TeamTaskId, revision: 1, subject: 'Verify staging push', description: '',
        status: 'in_progress', ownerName: 'Atlas', blockedBy: ['st-1' as TeamTaskId], writeScopes: [], ready: false, writeScopeWarnings: [],
      },
    ],
    waves: [{
      id: 'wave-pay' as TeamWaveId, label: 'Stripe v2 rollout', status: 'running',
      taskIds: ['st-1' as TeamTaskId, 'st-2' as TeamTaskId], memberNames: ['Nova', 'Atlas'], parentAgent: 'Lead', startedAt: now - 540_000,
    }],
    handoffs: [{
      id: 'ho-1' as TeamHandoffId, fromAgent: 'Nova', toAgent: 'Atlas', timestamp: now - 120_000,
      packet: {
        objective: 'SQL ready for staging check', constraints: [], keyFacts: [], artifactPaths: [],
        tokenBudget: 2000, compressionRatio: 0.8,
      },
    }],
  }
  const sessions = createSnapshotStore<SessionListState>({
    ids: [SESS_LEAD, SESS_NOVA, SESS_ATLAS],
    byId: {
      [SESS_LEAD]: summary(SESS_LEAD, 'Stripe v2 rollout', true, '/repo/payments'),
      [SESS_NOVA]: summary(SESS_NOVA, 'Nova payment worker', true, '/repo/payments'),
      [SESS_ATLAS]: summary(SESS_ATLAS, 'Atlas schema verifier', false, '/repo/payments'),
    },
    phase: 'ready',
    projectionsBySession: {
      [SESS_LEAD]: { state: 'ready', error: null, values: { agentTeam: leadTeam } },
      [SESS_NOVA]: {
        state: 'ready', error: null,
        values: {
          modelSelection: { lastUsed: null, next: { provider: 'anthropic', model: 'claude-sonnet-4-6' } },
          ...novaExtras,
        },
      },
      [SESS_ATLAS]: {
        state: 'ready', error: null,
        values: { ...atlasExtras },
      },
    },
  })
  const statuses = createSnapshotStore<SessionStatusSnapshot>(
    new Map([[SESS_NOVA, { running: true, pendingInteraction: undefined, completionUnread: false }]]),
  )
  const t = options?.locale === 'zh' ? tZh : tEn
  const props: SwarmPageProps = {
    useSessions: bindSnapshotSelector(sessions), useSessionStatus: bindSnapshotSelector(statuses),
    useCluster: bindSnapshotSelector(controller.store), clusterActions: controller.actions,
    openOrgPage, openSession, t,
  } as SwarmPageProps

  return {
    ctx, spaceScopeStore,
    props, controller, sessions, orgStore, wsLoad, wsAct, listRoster, agentActivity, listFleetSnapshot,
    querySwarmTimeline, capturedSignals, setPaused, openThread, abortSession, sendTurn, answerQuestion,
    createSwarmSession, openSession,
  }
}

describe('Agent cluster visibility-scoped store & AbortSignal lifecycle', () => {
  it('reads a Host-supplied text in the language on screen', () => {
    const h = buildClusterHarness()
    h.ctx.provide('locale' as never, { resolveText: (text: { readonly zh: string }) => text.zh } as never)
    expect(h.controller.actions.resolveText?.({ en: 'Run', zh: '运行' })).toBe('运行')
  })

  it('reads roster, activity, fleet, timeline, and workspace kinds only while visible and aborts on hide or unmount', async () => {
    const h = buildClusterHarness()
    expect(h.listRoster).not.toHaveBeenCalled()
    expect(h.agentActivity).not.toHaveBeenCalled()
    expect(h.listFleetSnapshot).not.toHaveBeenCalled()
    expect(h.wsLoad).not.toHaveBeenCalledWith('run')
    expect(h.wsLoad).not.toHaveBeenCalledWith('task')
    expect(h.wsLoad).not.toHaveBeenCalledWith('inbox')
    const view = render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })
    expect(h.listRoster).toHaveBeenCalledTimes(1)
    expect(h.agentActivity).toHaveBeenCalledTimes(1)
    expect(h.listFleetSnapshot).toHaveBeenCalledTimes(1)
    expect(h.wsLoad).toHaveBeenCalledWith('run')
    expect(h.wsLoad).toHaveBeenCalledWith('task')
    expect(h.wsLoad).toHaveBeenCalledWith('inbox')
    expect(h.capturedSignals.length).toBeGreaterThanOrEqual(3)
    expect(h.capturedSignals.every(sig => !sig.aborted)).toBe(true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(h.capturedSignals.every(sig => sig.aborted)).toBe(true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve() })
    expect(h.listRoster).toHaveBeenCalledTimes(2)
    const latestSignal = h.capturedSignals[h.capturedSignals.length - 1]
    expect(latestSignal?.aborted).toBe(false)
    view.unmount()
    expect(latestSignal?.aborted).toBe(true)
  })
})

describe('Agent cluster Live tab & right-hand detail panel', () => {
  it('renders mission lanes, Your turn segments, dependency arrows, Free agents, Finished today, and inline detail actions', async () => {
    const h = buildClusterHarness()
    const { container } = render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })

    // Mission lanes, step progress, warm 'Your turn' segment, dependency SVG arrow, Free group, and Finished today.
    expect(screen.getAllByText('Stripe v2 rollout').length).toBeGreaterThan(0)
    expect(screen.getByText(en['cluster.yourTurn'])).toBeTruthy()
    expect(container.querySelectorAll('svg path').length).toBeGreaterThan(0)
    expect(screen.getByRole('region', { name: en['cluster.freeGroup'] }).textContent).toContain('Sage')
    expect(screen.getByRole('region', { name: en['cluster.finishedToday'] }).textContent).toContain('Finished deliverable 1')

    // Show all finished items (5 total > 4 preview limit).
    fireEvent.click(screen.getByRole('button', { name: en['cluster.showAll'] }))
    expect(screen.getAllByText('Finished deliverable 5').length).toBeGreaterThan(0)

    // Select waiting agent Atlas -> inline approval prompt (`Allow once`) resolves via workspaceStore.act('allowRequest').
    const waitingBtn = container.querySelector<HTMLButtonElement>('[data-lane-state="waiting"] button')!
    fireEvent.click(waitingBtn)
    expect(screen.getAllByText('Push schema migration to staging?').length).toBeGreaterThan(0)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en['cluster.allowOnce'] }))
      await Promise.resolve()
    })
    expect(h.wsAct).toHaveBeenCalledWith('allowRequest', { id: 'inb-atlas', scope: 'once' })

    // Select working agent Nova -> verify projections (cost/budget, tokens + steps, context %, output, todos, pause, stop, message).
    const novaBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-lane-agent] > button'))
      .find(btn => btn.textContent?.includes('Nova'))!
    fireEvent.click(novaBtn)
    const detail = screen.getByRole('complementary', { name: en['cluster.agentDetailAria'] })
    expect(detail.textContent).toContain('$1.42 of $5.00')
    expect(detail.textContent).toContain('17.0k tok · 9 steps')
    expect(detail.textContent).toContain('48k of 200k tokens')
    expect(detail.textContent).toContain('✓ 18 passed')
    expect(detail.textContent).toContain('Generate Stripe migration SQL')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en['cluster.pauseAgent'] }))
      fireEvent.click(screen.getByRole('button', { name: en['cluster.stopAgent'] }))
      await Promise.resolve()
    })
    expect(h.setPaused).toHaveBeenCalledWith({ residentId: 'nova', paused: true }, expect.any(AbortSignal))
    expect(h.abortSession).toHaveBeenCalled()

    const msgInput = screen.getByLabelText(en['cluster.tellAgent'].replace('{name}', 'Nova'))
    fireEvent.change(msgInput, { target: { value: 'Prioritize EU webhooks' } })
    await act(async () => {
      fireEvent.submit(msgInput.closest('form')!)
      await Promise.resolve()
    })
    expect(h.sendTurn).toHaveBeenCalledWith([{ type: 'text', text: 'Prioritize EU webhooks' }], 'steer')

    // Zoom menu & status filter pill.
    fireEvent.click(screen.getByRole('button', { name: en['cluster.lastHour'] }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: en['cluster.last4Hours'] }))
    expect(screen.getByRole('button', { name: en['cluster.last4Hours'] })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en['cluster.newMission'] }))
    expect(h.createSwarmSession).toHaveBeenCalled()
  })

  it('keeps a typed message with its agent and selects that agent once the field is used', async () => {
    const h = buildClusterHarness()
    const { container } = render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })
    const shown = () => screen.getByRole('complementary', { name: en['cluster.agentDetailAria'] }).getAttribute('data-detail-agent')
    const field = (name: string) => screen.getByLabelText<HTMLInputElement>(en['cluster.tellAgent'].replace('{name}', name))
    const lane = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>('[data-lane-agent] > button'))
      .find(btn => btn.textContent.includes(name))!

    const first = shown()
    expect(h.controller.store.getSnapshot().selectedAgentId).toBeNull()
    fireEvent.focus(screen.getByRole('complementary').querySelector('form input')!)
    expect(h.controller.store.getSnapshot().selectedAgentId).toBe(first)

    fireEvent.click(lane('Nova'))
    fireEvent.change(field('Nova'), { target: { value: 'Prioritize EU webhooks' } })
    fireEvent.click(lane('Atlas'))
    expect(field('Atlas').value).toBe('')
    fireEvent.click(lane('Nova'))
    expect(field('Nova').value).toBe('Prioritize EU webhooks')
  })

  it('answers session userQuestions inline and handles loading, error+retry, offline, read-only, and zh locale', async () => {
    const hQ = buildClusterHarness({ locale: 'zh' })
    render(<SwarmPage {...hQ.props} />)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('heading', { name: zh['page.title'] })).toBeTruthy()
    expect(screen.getByRole('tab', { name: zh['cluster.tabLive'] })).toBeTruthy()
    cleanup()

    // 2. Loading state skeleton when workspace & sessions are still loading.
    const hLoad = buildClusterHarness({ personLoading: true })
    hLoad.sessions.set({ ids: [], byId: {}, phase: 'pending', projectionsBySession: {} })
    const loadView = render(<SwarmPage {...hLoad.props} />)
    expect(loadView.container.querySelector('[aria-busy="true"]')).not.toBeNull()
    cleanup()

    // 3. Error state + Retry when roster fails and 0 agents are loaded.
    const hErr = buildClusterHarness({ personLoading: true, remoteError: 'Fleet gateway unreachable' })
    hErr.sessions.set({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
    render(<SwarmPage {...hErr.props} />)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByText('Fleet gateway unreachable')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['cluster.retry'] }))
    expect(hErr.listRoster).toHaveBeenCalledTimes(2)
    cleanup()

    // 4. Offline & guest view-only notices hide mutation triggers.
    const hGuest = buildClusterHarness({ link: 'reconnecting', guestSelf: true })
    render(<SwarmPage {...hGuest.props} />)
    await act(async () => { await Promise.resolve() })
    expect(screen.getByText(en['cluster.offlineNotice'])).toBeTruthy()
    expect(screen.getByText(en['cluster.viewOnlyNotice'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['cluster.newMission'] })).toBeNull()
  })
})

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('Agent cluster first-batch loading gate, partial failures, and refresh stability', () => {
  it('waits for runs, tasks, roster, activity, and timeline before painting content and detail panel', async () => {
    const h = buildClusterHarness()
    const runGate = deferred<undefined>()
    const taskGate = deferred<undefined>()
    const rosterGate = deferred<unknown>()
    const activityGate = deferred<unknown>()
    const timelineGate = deferred<unknown>()

    const defaultRoster: unknown = await h.listRoster()
    const defaultActivity: unknown = await h.agentActivity()
    h.listRoster.mockReset().mockImplementation(() => rosterGate.promise)
    h.agentActivity.mockReset().mockImplementation(() => activityGate.promise)
    h.wsLoad.mockReset().mockImplementation((kind: string) => {
      if (kind === 'run') return runGate.promise
      if (kind === 'task') return taskGate.promise
      return Promise.resolve()
    })
    const work: unknown = await h.wsAct('querySwarmWork')
    h.wsAct.mockReset().mockImplementation((action: string) => {
      if (action === 'querySwarmTimeline') return timelineGate.promise
      if (action === 'querySwarmWork') return Promise.resolve(work)
      return Promise.resolve({ ok: true, value: undefined })
    })

    // Preloaded org.people already contains Nova, Atlas, and Sage before SwarmPage mounts.
    expect(h.orgStore.getSnapshot().people.length).toBeGreaterThan(0)

    const { container } = render(<SwarmPage {...h.props} />)
    // Frame 0 before async resolution keeps the skeleton and mounts neither live content nor detail panel.
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(container.querySelector('[data-cluster-tab="live"]')).toBeNull()
    expect(screen.queryByRole('complementary', { name: en['cluster.agentDetailAria'] })).toBeNull()

    // Resolve parts one by one: loading stays up until every part of the first batch has arrived.
    await act(async () => {
      runGate.resolve(undefined)
      await Promise.resolve()
    })
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByRole('complementary', { name: en['cluster.agentDetailAria'] })).toBeNull()

    await act(async () => {
      taskGate.resolve(undefined)
      rosterGate.resolve(defaultRoster)
      await Promise.resolve()
    })
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByRole('complementary', { name: en['cluster.agentDetailAria'] })).toBeNull()

    await act(async () => {
      activityGate.resolve(defaultActivity)
      await Promise.resolve()
    })
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()

    // Final timeline slice settles -> content and complete detail panel paint together in one step.
    await act(async () => {
      timelineGate.resolve({ ok: true, value: undefined })
      await Promise.resolve()
    })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(container.querySelector('[data-cluster-tab="live"]')).not.toBeNull()
    expect(screen.getAllByText('Stripe v2 rollout').length).toBeGreaterThan(0)
    expect(screen.getByRole('region', { name: en['cluster.freeGroup'] }).textContent).toContain('Sage')
    expect(screen.getByRole('region', { name: en['cluster.finishedToday'] }).textContent).toContain('Finished deliverable 1')

    const detail = screen.getByRole('complementary', { name: en['cluster.agentDetailAria'] })
    // The avatar drawing loads on demand.
    await waitFor(() => { expect(detail.querySelector('[data-bot-live] svg')).not.toBeNull() })
    cleanup()

    // A Space without agents exits loading after its first batch and shows its invitation.
    const hEmpty = buildClusterHarness({ personLoading: true })
    hEmpty.sessions.set({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
    hEmpty.wsAct.mockResolvedValue(workAnswer())
    hEmpty.listRoster.mockResolvedValue({ ok: true, value: { humans: [], canManage: true, agents: [] } })
    hEmpty.agentActivity.mockResolvedValue({ ok: true, value: [] })
    hEmpty.listFleetSnapshot.mockResolvedValue({
      runs: [],
      fanOuts: [],
      budget: { totalCostUsd: 0, totalInputTokens: 0, totalOutputTokens: 0, activeRuns: 0 },
    })
    const emptyView = render(<SwarmPage {...hEmpty.props} />)
    expect(emptyView.container.querySelector('[aria-busy="true"]')).not.toBeNull()
    await act(async () => { await Promise.resolve() })
    expect(emptyView.container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(screen.getByText(en['cluster.liveEmptyTitle'])).toBeTruthy()
    expect(screen.getByText(en['cluster.inviteDetail'])).toBeTruthy()
  })

  it('applies live updates that arrived during the first batch once it is shown', async () => {
    const waiting: HarnessFleetPendingApproval = {
      approvalId: 'ap-1', runId: 'run-1', harnessId: 'codex', toolName: 'bash', riskLevel: 'low', reason: 'Run the tests', createdAt: 1,
    }
    const h = buildClusterHarness({ fleetFrames: [{ kind: 'approvals', pendingApprovals: [waiting] }] })
    render(<SwarmPage {...h.props} />)
    expect(h.controller.store.getSnapshot()).toMatchObject({ loading: true, fleet: { pendingApprovals: [] } })
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })
    expect(h.controller.store.getSnapshot()).toMatchObject({ loading: false, fleet: { pendingApprovals: [waiting] } })
  })

  it('ends loading when one part of the first batch fails while keeping the parts that succeeded', async () => {
    const h = buildClusterHarness()
    const activityGate = deferred<unknown>()
    h.agentActivity.mockReset().mockImplementation(() => activityGate.promise)

    const { container } = render(<SwarmPage {...h.props} />)
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()

    await act(async () => {
      activityGate.reject(new Error('Activity service unavailable'))
      await Promise.resolve()
    })

    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('Activity service unavailable')
    expect(container.querySelector('[data-cluster-tab="live"]')).not.toBeNull()
    expect(screen.getByRole('complementary', { name: en['cluster.agentDetailAria'] })).toBeTruthy()
  })

  it('does not show loading again on a later refresh or when switching to a Space with data already held', async () => {
    const h = buildClusterHarness()
    let accessSpaceId = 'space-a'
    h.ctx.provide('uiSpaceMemberAccess' as never, {
      getSnapshot: () => ({ spaceId: accessSpaceId }),
      subscribe: () => () => undefined,
    } as never)
    h.spaceScopeStore.set({ ...EMPTY_SWARM_SPACE_SCOPE, activeSpaceId: 'space-a' })

    const { container } = render(<SwarmPage {...h.props} />)
    await act(async () => { await Promise.resolve() })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(container.querySelector('[data-cluster-tab="live"]')).not.toBeNull()

    // 1. Later refresh (`retry`) keeps existing content visible without flashing loading while RPCs are pending.
    const refreshRosterGate = deferred<unknown>()
    const refreshActivityGate = deferred<unknown>()
    const defaultRoster: unknown = await h.listRoster()
    const defaultActivity: unknown = await h.agentActivity()
    h.listRoster.mockReset().mockImplementation(() => refreshRosterGate.promise)
    h.agentActivity.mockReset().mockImplementation(() => refreshActivityGate.promise)

    let retryPromise!: Promise<void>
    act(() => {
      retryPromise = h.controller.actions.retry()
    })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(container.querySelector('[data-cluster-tab="live"]')).not.toBeNull()

    await act(async () => {
      refreshRosterGate.resolve(defaultRoster)
      refreshActivityGate.resolve(defaultActivity)
      await retryPromise
    })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()

    // 2. Local Space scope change with data already held does not bring loading back.
    const localSwitchGate = deferred<unknown>()
    h.listRoster.mockReset().mockImplementation(() => localSwitchGate.promise)
    h.agentActivity.mockReset().mockResolvedValue(defaultActivity)

    act(() => {
      h.spaceScopeStore.set({ ...EMPTY_SWARM_SPACE_SCOPE, activeSpaceId: 'space-local-b' })
      h.controller.resetForSpaceSwitch()
    })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(container.querySelector('[data-cluster-tab="live"]')).not.toBeNull()

    await act(async () => {
      localSwitchGate.resolve(defaultRoster)
      await Promise.resolve()
    })

    // 3. Remote Space switch to an unvisited Space without held data DOES wait for its first batch.
    const unvisitedGate = deferred<unknown>()
    h.listRoster.mockReset().mockImplementation(() => unvisitedGate.promise)
    act(() => {
      accessSpaceId = 'space-c'
      h.spaceScopeStore.set({ ...EMPTY_SWARM_SPACE_SCOPE, activeSpaceId: 'space-c' })
      h.controller.resetForSpaceSwitch()
    })
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()

    await act(async () => {
      unvisitedGate.resolve(defaultRoster)
      await Promise.resolve()
    })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()

    // 4. Remote Space switch BACK to 'space-a' (data already held in cache) keeps content visible without loading.
    const returnGate = deferred<unknown>()
    h.listRoster.mockReset().mockImplementation(() => returnGate.promise)
    act(() => {
      accessSpaceId = 'space-a'
      h.spaceScopeStore.set({ ...EMPTY_SWARM_SPACE_SCOPE, activeSpaceId: 'space-a' })
      h.controller.resetForSpaceSwitch()
    })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(container.querySelector('[data-cluster-tab="live"]')).not.toBeNull()

    await act(async () => {
      returnGate.resolve(defaultRoster)
      await Promise.resolve()
    })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
  })

  it('waits for workspaceStore attachment and resync when opened by address while link is connecting', async () => {
    const ctx = new Context()
    let link: 'connecting' | 'live' = 'connecting'
    const wsListeners = new Set<() => void>()
    let kinds: Record<string, { readonly status: string; readonly items: readonly object[] }> = {
      person: {
        status: 'ready',
        items: [{ id: 'nova', kind: 'agent', name: 'Nova', role: 'r-eng', team: 'team-pay', status: 'active' }],
      },
      run: { status: 'loading', items: [] },
      task: { status: 'loading', items: [] },
    }
    const wsLoad = vi.fn().mockImplementation(async (kind: string) => {
      if (link === 'connecting') {
        const aborted = new Error('resync superseded initial query')
        aborted.name = 'AbortError'
        throw aborted
      }
      if (kind === 'inbox') {
        kinds = {
          ...kinds,
          inbox: {
            status: 'ready',
            items: [{ id: 'inb-1', kind: 'approval', status: 'open', agent: 'nova', title: 'Approve deploy?' }],
          },
        }
        for (const fn of wsListeners) fn()
      }
    })
    ctx.provide('workspaceStore' as never, {
      getSnapshot: () => ({ link, kinds }),
      subscribe: (fn: () => void) => {
        wsListeners.add(fn)
        return () => { wsListeners.delete(fn) }
      },
      load: wsLoad,
      act: vi.fn().mockResolvedValue(workAnswer([workItem('run:r-1', 'nova', 'running', 'Ship fix', Date.now(), SESS_NOVA)])),
    } as never)
    ctx.provide('remote.residentProfile' as never, {
      listRoster: vi.fn().mockResolvedValue({
        ok: true,
        value: {
          humans: [],
          canManage: true,
          agents: [{ residentId: 'nova', name: 'Nova', status: 'active', revision: 1, roles: [], frozen: false }],
        },
      }),
      agentActivity: vi.fn().mockResolvedValue({
        ok: true,
        value: [{ residentId: 'nova', state: 'working', sessionId: SESS_NOVA, task: { runId: 'r-1', taskId: 'T-1', title: 'Ship fix' } }],
      }),
    } as never)

    const orgStore = createOrgSnapshotStore(ctx, { deferPageKinds: true })
    const spaceScopeStore = createSnapshotStore<SwarmSpaceScope>(EMPTY_SWARM_SPACE_SCOPE)
    const timeline = createSwarmTimelineController(ctx, { lazy: true })
    const controller = createClusterPageController(ctx, {
      orgStore,
      spaceScopeStore,
      timeline,
      createSwarmSession: vi.fn().mockResolvedValue(SESS_LEAD),
      openSession: vi.fn(),
      openOrgPage: vi.fn(),
      navigateSource: vi.fn(),
      configureAgent: vi.fn(),
      adoptAgent: vi.fn(),
      refusedText: result => refusedActionText(result, tEn),
    })
    const sessions = createSnapshotStore<SessionListState>({
      ids: [],
      byId: {},
      phase: 'ready',
      projectionsBySession: {},
    })
    const statuses = createSnapshotStore<SessionStatusSnapshot>(new Map())
    const props = {
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: bindSnapshotSelector(statuses),
      useCluster: bindSnapshotSelector(controller.store),
      clusterActions: controller.actions,
      openOrgPage: vi.fn(),
      openSession: vi.fn(),
      t: tEn,
    } as SwarmPageProps

    const { container } = render(<SwarmPage {...props} />)
    await act(async () => { await Promise.resolve() })
    // Even though person, listRoster, and agentActivity already resolved, workspaceStore link is still 'connecting'.
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(container.querySelector('[data-cluster-tab="live"]')).toBeNull()

    // Now workspaceStore completes its resync and transitions link to 'live' with runs and tasks populated.
    await act(async () => {
      link = 'live'
      kinds = {
        ...kinds,
        project: { status: 'ready', items: [{ id: 'proj-1', name: 'Address Open Mission', status: 'active' }] },
        run: {
          status: 'ready',
          items: [{ id: 'r-1', agent: 'nova', project: 'proj-1', status: 'running', title: 'Ship fix', startedAt: Date.now() - 60_000 }],
        },
        task: {
          status: 'ready',
          items: [{ id: 'T-1', title: 'Ship fix', status: 'progress', assignee: 'nova', project: 'proj-1', prio: 1 }],
        },
      }
      for (const fn of wsListeners) fn()
      await Promise.resolve()
    })

    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(screen.getAllByText('Address Open Mission').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Approve deploy?').length).toBeGreaterThan(0)
  })
})
