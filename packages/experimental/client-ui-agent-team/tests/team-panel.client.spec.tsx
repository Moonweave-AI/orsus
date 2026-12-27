// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Profiler } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  TeamMemberProjection, TeamProjection, TeamTaskId, TeamTaskView as TeamTask,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import type { SessionListState, SessionSnapshot, SessionSummary, UseProjection } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import { TeamPanel, type TeamPanelProps } from '../src/client/TeamPanel.tsx'
import { zh } from '../src/client/locales.ts'
import { INITIAL_CLUSTER_PAGE_STATE } from '../src/client/cluster-store.ts'
import type { ClusterPageActions, ClusterPageState } from '../src/client/cluster-types.ts'
import { EMPTY_ORG_SNAPSHOT } from '../src/client/org-swarm-store.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const SESSION = 'lead' as SessionId
const WORKER = 'worker-id' as SessionId
const TASK_1 = 'task-1' as TeamTaskId
const TASK_2 = 'task-2' as TeamTaskId
const task: TeamTask = {
  id: TASK_1,
  revision: 1,
  subject: 'Implement runtime',
  description: 'Build the Team runtime',
  status: 'in_progress',
  ownerName: 'lead',
  blockedBy: [],
  writeScopes: ['src'],
  ready: false,
  writeScopeWarnings: ['write scopes overlap with task-2'],
}
const lead: TeamMemberProjection = { id: SESSION, name: 'lead', role: 'lead', phase: 'active' }
const worker: TeamMemberProjection = {
  id: WORKER, name: 'worker', role: 'teammate', phase: 'active',
}
const team: TeamProjection = { members: [lead, worker], tasks: [task] }

let lastOpen = createSnapshotStore(false)

type Projections = SessionListState['projectionsBySession']

function summary(id: SessionId, running: boolean): SessionSummary {
  return { id, displayTitle: id, running, retainedBy: {}, blank: false, updatedAt: 0 }
}

function bench(options: {
  projections?: Projections
  sessionId?: SessionId
  parentSessionId?: SessionId
  openState?: SessionSnapshot['openState']
  statuses?: SessionStatusSnapshot
  running?: Record<SessionId, boolean>
} = {}) {
  const sessionId = options.sessionId ?? SESSION
  const byId: Record<SessionId, SessionSummary> = {}
  for (const [id, running] of Object.entries(options.running ?? {}) as [SessionId, boolean][]) byId[id] = summary(id, running)
  const sessions = createSnapshotStore<SessionListState>({
    ids: Object.keys(byId) as SessionId[], byId, phase: 'ready',
    projectionsBySession: options.projections ?? { [SESSION]: { state: 'ready', error: null, values: { agentTeam: team } } },
  })
  const statuses = createSnapshotStore<SessionStatusSnapshot>(options.statuses ?? new Map())
  const session = createSnapshotStore<SessionSnapshot>({
    sessionId,
    pendingSubmissions: [],
    running: false,
    subagent: options.parentSessionId === undefined
      ? null
      : { address: { parentSessionId: options.parentSessionId, childSessionId: sessionId, mode: 'continuable' } },
    removed: false,
    openState: options.openState ?? 'open',
    openError: null,
    hasMore: false,
    loadingOlder: false,
    promptError: null,
    blank: false,
    lastAgentError: null,
    promptAttempted: false,
    awaitingFirstTurn: false,
  })
  const useSessions = bindSnapshotSelector(sessions)
  const open = createSnapshotStore(false)
  lastOpen = open
  const clusterActions = {
    setPageVisible: vi.fn(), decidePrompt: vi.fn().mockResolvedValue(true), selectAgent: vi.fn(),
    openAgentSession: vi.fn(), startNewMission: vi.fn(),
  } as Partial<ClusterPageActions> as ClusterPageActions
  const injected = { openTeammate: vi.fn(), openClusterPage: vi.fn(), clusterActions }
  const cluster = createSnapshotStore<ClusterPageState>(INITIAL_CLUSTER_PAGE_STATE)
  const props: TeamPanelProps = {
    sessionId,
    useSession: bindSnapshotSelector(session),
    useProjection: ((key: string, select?: (value: unknown) => unknown) => {
      const value = useSessions(state => state.projectionsBySession[sessionId]?.values[
        key as keyof SessionListState['projectionsBySession'][SessionId]['values']
      ])
      return select === undefined ? value : select(value)
    }) as UseProjection,
    useSessions,
    useSessionStatus: bindSnapshotSelector(statuses),
    ...injected,
    useOpen: bindSnapshotSelector(open),
    useCluster: bindSnapshotSelector(cluster),
    setOpen: (value: boolean) => { act(() => { open.set(value) }) },
    t: makeTranslate(zh, commonZh),
  } as TeamPanelProps
  return { props, injected, sessions, statuses, session, cluster }
}

function openPanel(): void {
  act(() => { lastOpen.set(true) })
}

function setProjectionSnapshot(
  sessions: ReturnType<typeof bench>['sessions'],
  sessionId: SessionId,
  snapshot: Projections[SessionId],
): void {
  act(() => {
    const current = sessions.getSnapshot()
    sessions.set({ ...current, projectionsBySession: { ...current.projectionsBySession, [sessionId]: snapshot } })
  })
}

function setProjection(sessions: ReturnType<typeof bench>['sessions'], sessionId: SessionId, value: TeamProjection): void {
  setProjectionSnapshot(sessions, sessionId, { state: 'ready', error: null, values: { agentTeam: value } })
}

describe('TeamPanel', () => {
  it('renders the Lead projection and applies later projection frames without any user action', async () => {
    const b = bench()
    render(<TeamPanel {...b.props} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    openPanel()
    expect(await screen.findByText('Implement runtime')).toBeTruthy()
    expect(screen.getByText('write scopes overlap with task-2')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /刷新|Refresh/u })).toBeNull()

    setProjection(b.sessions, SESSION, {
      members: [lead, worker, { id: 'worker-b' as SessionId, name: 'worker-b', role: 'teammate', phase: 'provisioning' }],
      tasks: [task, { ...task, id: TASK_2, subject: 'Pushed task', status: 'pending', ready: true, writeScopeWarnings: [] }],
    })
    expect(screen.getByText('Pushed task')).toBeTruthy()
    expect(screen.getByRole('button', { name: /worker-b/u })).toHaveProperty('disabled', true)
    expect(screen.getByRole('heading', { name: /3$/u })).toBeTruthy()
  })

  it('overlays live Session status and the durable model selection on roster rows', () => {
    const statuses: SessionStatusSnapshot = new Map([[WORKER, { running: true, pendingInteraction: undefined, completionUnread: false }]])
    const b = bench({
      statuses,
      running: { [SESSION]: true },
      projections: {
        [SESSION]: {
          state: 'ready', error: null,
          values: { agentTeam: team, modelSelection: { lastUsed: null, next: { provider: 'p', model: 'lead-model' } } },
        },
        [WORKER]: {
          state: 'ready', error: null,
          values: { modelSelection: { lastUsed: { provider: 'p', model: 'worker-model' }, next: { provider: 'p', model: 'worker-model' } } },
        },
      },
    })
    render(<TeamPanel {...b.props} />)
    openPanel()
    expect(screen.getByRole('button', { name: new RegExp(`lead.*${zh['memberStatus.running']}.*lead-model`, 'u') })).toBeTruthy()
    expect(screen.getByRole('button', { name: new RegExp(`worker.*${zh['memberStatus.running']}.*worker-model`, 'u') })).toBeTruthy()

    act(() => { b.statuses.set(new Map([[WORKER, { running: false, pendingInteraction: undefined, completionUnread: false }]])) })
    expect(screen.getByRole('button', { name: /^worker.*未运行/u })).toBeTruthy()

    act(() => {
      b.statuses.set(new Map())
      b.sessions.update((draft) => { draft.byId[WORKER] = summary(WORKER, true) })
    })
    expect(screen.getByRole('button', { name: /^worker.*运行中/u })).toBeTruthy()
  })

  it('reads the Lead projection from an addressed teammate conversation', () => {
    const b = bench({ sessionId: WORKER, parentSessionId: SESSION })
    render(<TeamPanel {...b.props} />)
    openPanel()
    expect(screen.getByText('Implement runtime')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^worker/u }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /^lead/u }))
    expect(b.injected.openTeammate).toHaveBeenCalledWith(WORKER, SESSION)
  })

  it.each([false, true])('accepts shared baselines and late capability updates (teammate page: %s)', (addressed) => {
    const b = bench({
      ...(addressed ? { sessionId: WORKER, parentSessionId: SESSION } : {}),
      projections: {}, openState: 'loading',
    })
    render(<TeamPanel {...b.props} />)
    openPanel()
    expect(screen.getByRole('status').textContent).toBe(zh.loading)
    act(() => { b.session.set({ ...b.session.getSnapshot(), openState: 'open' }) })
    expect(screen.getByRole('status').textContent).toContain(zh.unavailable)
    setProjectionSnapshot(b.sessions, SESSION, { state: 'idle', error: null, values: { agentTeam: team } })
    expect(screen.getByText('Implement runtime')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    setProjectionSnapshot(b.sessions, SESSION, { state: 'idle', error: null, values: {} })
    expect(screen.getByRole('status').textContent).toContain(zh.unavailable)
    setProjection(b.sessions, SESSION, { members: [lead], tasks: [] })
    expect(screen.getByText(zh.empty)).toBeTruthy()
  })

  it('waits for the shared Session list and accepts cached projections without an explicit read', () => {
    const b = bench({ projections: {} })
    b.sessions.update((draft) => { draft.phase = 'pending' })
    render(<TeamPanel {...b.props} />)
    openPanel()
    expect(screen.getByRole('status').textContent).toBe(zh.loading)
    act(() => { b.sessions.set({
      ...b.sessions.getSnapshot(), phase: 'ready',
      projectionsBySession: { [SESSION]: { state: 'idle', error: null, values: { agentTeam: team } } },
    }) })
    expect(screen.getByText('Implement runtime')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([false, true])('ignores unrelated Session updates (teammate page: %s)', (addressed) => {
    const b = bench(addressed ? { sessionId: WORKER, parentSessionId: SESSION } : {})
    const onRender = vi.fn()
    render(<Profiler id="team" onRender={onRender}><TeamPanel {...b.props} /></Profiler>)
    openPanel()
    onRender.mockClear()

    act(() => {
      const current = b.sessions.getSnapshot()
      const projectionsBySession = Object.fromEntries(Object.entries(current.projectionsBySession)
        .map(([id, snapshot]) => [id, { ...snapshot }]))
      b.sessions.set({
        ...current,
        byId: { ...current.byId, ['unrelated' as SessionId]: summary('unrelated' as SessionId, true) },
        projectionsBySession: {
          ...projectionsBySession,
          ['unrelated' as SessionId]: { state: 'ready', error: null, values: { agentTeam: { members: [], tasks: [] } } },
        },
      })
      b.statuses.set(new Map([['unrelated' as SessionId, { running: true, pendingInteraction: undefined, completionUnread: false }]]))
    })
    expect(onRender).not.toHaveBeenCalled()

    setProjectionSnapshot(b.sessions, WORKER, {
      state: 'ready', error: null,
      values: { modelSelection: { lastUsed: null, next: { provider: 'p', model: 'updated-worker-model' } } },
    })
    expect(screen.getByRole('button', { name: /worker.*updated-worker-model/u })).toBeTruthy()
    setProjection(b.sessions, SESSION, { ...team, tasks: [{ ...task, subject: 'Updated parent task' }] })
    expect(screen.getByText('Updated parent task')).toBeTruthy()
  })

  it('shows capability absence after a successful read instead of loading forever', () => {
    const b = bench({ projections: { [SESSION]: { state: 'ready', error: null, values: {} } } })
    render(<TeamPanel {...b.props} />)
    openPanel()
    expect(screen.queryByText(zh.loading)).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Team 暂不可用')
    fireEvent.click(screen.getByRole('button', { name: zh['cluster.openPage'] }))
    expect(b.injected.openClusterPage).toHaveBeenCalledWith(SESSION, 'live')
  })

  it('surfaces a Team projection failure beside the last valid state', () => {
    const b = bench({
      projections: { [SESSION]: { state: 'ready', error: null, values: { agentTeam: { ...team, failure: 'revision is not contiguous' } } } },
    })
    render(<TeamPanel {...b.props} />)
    openPanel()
    expect(screen.getByRole('alert').textContent).toBe('团队持久记录无效：revision is not contiguous')
    expect(screen.getByText('Implement runtime')).toBeTruthy()
  })

  it('renders roster/task state variants and reports navigation failures', () => {
    const { ownerName: _ownerName, ...unownedTask } = task
    const b = bench({
      projections: {
        [SESSION]: {
          state: 'ready', error: null,
          values: {
            agentTeam: {
              members: [
                lead,
                worker,
                { id: 'failed-id' as SessionId, name: 'failed-worker', role: 'teammate', phase: 'failed', error: 'provider failed' },
                { id: 'provisioning-id' as SessionId, name: 'provisioning-worker', role: 'teammate', phase: 'provisioning' },
              ],
              tasks: [
                { ...unownedTask, id: 'ready-task' as TeamTaskId, status: 'pending', ready: true },
                { ...unownedTask, id: 'blocked-task' as TeamTaskId, status: 'pending', ready: false, blockedBy: [TASK_1] },
                { ...task, id: 'completed-task' as TeamTaskId, status: 'completed', ownerName: 'worker' },
              ],
            },
          },
        },
      },
    })
    b.injected.openTeammate = vi.fn(() => { throw new Error('navigation failed') })
    render(<TeamPanel {...b.props} {...b.injected} />)
    openPanel()
    expect(screen.getByText('provider failed')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /failed-worker/u }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /provisioning-worker/u }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /^lead/u }).disabled).toBe(true)
    expect([...document.querySelectorAll('li[data-status]')].map(step => step.getAttribute('data-status'))).toEqual(['pending', 'pending', 'completed'])

    fireEvent.click(screen.getByRole('button', { name: /^worker/u }))
    expect(screen.getByRole('alert').textContent).toBe('Error: navigation failed')
    fireEvent.click(screen.getByRole('button', { name: /Dismiss error|关闭错误提示/u }))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^worker/u }))
    expect(screen.getByRole('alert').textContent).toBe('Error: navigation failed')
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes the panel and clears a navigation failure when the conversation switches sessions', () => {
    const b = bench()
    b.injected.openTeammate = vi.fn(() => { throw new Error('navigation failed') })
    const rendered = render(<TeamPanel {...b.props} {...b.injected} />)
    openPanel()
    fireEvent.click(screen.getByRole('button', { name: /^worker/u }))
    expect(screen.getByRole('alert')).toBeTruthy()

    const next = bench({ sessionId: 'next-lead' as SessionId, projections: {}, openState: 'loading' })
    rendered.rerender(<TeamPanel {...next.props} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    openPanel()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe(zh.loading)
  })

  it('keeps panel interactions open and dismisses on outside pointer or Escape', () => {
    const b = bench()
    const rendered = render(<TeamPanel {...b.props} />)
    openPanel()
    const panel = screen.getByRole('dialog')
    expect(rendered.container.contains(panel)).toBe(false)
    expect(document.activeElement).toBe(panel)
    fireEvent.pointerDown(panel)
    expect(screen.getByRole('dialog')).toBe(panel)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    openPanel()
    fireEvent.keyDown(screen.getByRole('button', { name: /^worker/u }), { key: 'Enter' })
    expect(screen.queryByRole('dialog')).not.toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { name: /^worker/u }), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('returns focus to the opening control when Escape closes the panel, and leaves a control focused outside alone', () => {
    const b = bench()
    render(<><button type="button">outside</button><TeamPanel {...b.props} /></>)
    const opener = screen.getByRole('button', { name: zh['header.trigger'] })
    opener.focus()
    fireEvent.click(opener)
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    fireEvent.keyDown(document.body, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: zh['header.trigger'] }))
    openPanel()
    const outside = screen.getByRole('button', { name: 'outside' })
    outside.focus()
    fireEvent.keyDown(outside, { key: 'Escape' })
    expect(document.activeElement).toBe(outside)
  })

  it('keeps projection updates live without polling while pinned', async () => {
    vi.useFakeTimers()
    const b = bench()
    render(<TeamPanel {...b.props} />)
    openPanel()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    setProjection(b.sessions, SESSION, { ...team, tasks: [{ ...task, subject: 'Pushed while pinned' }] })
    expect(screen.getByText('Pushed while pinned')).toBeTruthy()
  })

  it('loads cluster records only while open and uses the Org team name', () => {
    const b = bench()
    render(<TeamPanel {...b.props} />)
    expect(b.injected.clusterActions.setPageVisible).not.toHaveBeenCalled()
    openPanel()
    expect(b.injected.clusterActions.setPageVisible).toHaveBeenLastCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: zh['header.close'] }))
    expect(b.injected.clusterActions.setPageVisible).toHaveBeenLastCalledWith(false)
  })

  it('answers a waiting request of a team member with its buttons and shows a failed answer', async () => {
    const b = bench()
    b.cluster.set({
      ...INITIAL_CLUSTER_PAGE_STATE,
      org: {
        ...EMPTY_ORG_SNAPSHOT, connected: true,
        people: [{ id: 'nova', kind: 'agent', name: 'Nova', status: 'active' }],
        workSessions: [{ id: 'ws-1', agent: 'nova', sessionId: SESSION, status: 'waiting', title: 'Ship it' }],
        inbox: [{ id: 'ask-1', kind: 'approval', title: 'Push the branch', agent: 'nova', status: 'open', at: 1 }],
      },
    })
    render(<TeamPanel {...b.props} />)
    openPanel()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: zh['cluster.allowOnce'] })) })
    expect(b.injected.clusterActions.decidePrompt).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ask-1', source: 'inbox-approval' }), 'allow', undefined, undefined,
    )
    act(() => { b.cluster.set({ ...b.cluster.getSnapshot(), error: 'refused' }) })
    expect(screen.getByRole('alert').textContent).toBe('refused')
  })

  it('lists steps after the steps they wait for and opens the cluster map for this chat', () => {
    const b = bench()
    render(<TeamPanel {...b.props} />)
    openPanel()
    setProjection(b.sessions, SESSION, { ...team, tasks: [{ ...task, id: TASK_2, subject: 'Review runtime', blockedBy: [TASK_1] }, task] })
    const steps = [...document.querySelectorAll('li[data-status]')].map(step => step.textContent)
    expect(steps).toHaveLength(2)
    expect(steps[0]).toContain(task.subject)
    expect(steps[1]).toContain(zh['step.after'].replace('{steps}', task.subject))
    fireEvent.click(screen.getByRole('button', { name: zh['cluster.openPage'] }))
    expect(b.injected.openClusterPage).toHaveBeenCalledWith(SESSION, 'map')
  })

  it('opens from the header button and closes by the same button or the close button', () => {
    const b = bench()
    render(<TeamPanel {...b.props} />)
    const trigger = screen.getByRole('button', { name: zh['header.trigger'] })
    fireEvent.click(trigger)
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('button', { name: zh['header.close'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('clears Windows and macOS titlebar drag regions and disables app-region dragging on the header', () => {
    const cssText = readFileSync(resolve(import.meta.dirname, '../src/client/TeamPanel.module.css'), 'utf8')
    expect(cssText).toMatch(/html\[data-windows-titlebar\]:not\(\[data-fullscreen\]\)\)\s*\.panel/)
    expect(cssText).toContain('--dsw-frame-chrome-top')
    expect(cssText).toMatch(/html\[data-platform='darwin'\]:not\(\[data-fullscreen\]\)\)\s*\.panel/)
    expect(cssText).toMatch(/\.header\s*\{[^}]*-webkit-app-region:\s*no-drag;/s)
  })
})
