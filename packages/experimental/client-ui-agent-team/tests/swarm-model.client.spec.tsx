// @vitest-environment jsdom

import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  TeamHandoffId,
  TeamInsightId,
  TeamProjection,
  TeamSpanId,
  TeamTaskId,
  TeamWaveId,
} from '@moonweaveai/orsus-experimental-agent-team/client'
import type { SessionListState, SessionSummary } from '@moonweaveai/orsus-api-session-controller/client'
import type { SessionStatusSnapshot } from '@moonweaveai/orsus-client-ui-session/client'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import type { WorkspaceId } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { WorkspaceSpaceScope } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { ClusterAgentItem } from '../src/client/cluster-types.ts'
import { en } from '../src/client/locales.ts'
import {
  buildSwarmPromptDirective,
  createSwarmModeRegistry,
  EMPTY_ORG_SNAPSHOT,
  LAUNCH_ORG_SWARM_EVENT,
  type OrgSnapshot,
  type SwarmSpaceScope,
} from '../src/client/org-swarm-store.ts'
import { deriveSwarmViewModel, deriveUnifiedSwarmModel } from '../src/client/swarm-data.ts'
import { SwarmComposerChip } from '../src/client/SwarmComposerChip.tsx'
import { EMPTY_SWARM_TIMELINE_STATE } from '../src/client/swarm-timeline-store.ts'
import { SwarmPage, type SwarmPageInjected, type SwarmPageProps } from '../src/client/SwarmPage.tsx'
import { apply, inject, SWARM_PANEL_ID } from '../src/client/index.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const LEAD = 'lead-sess' as SessionId
const API = 'api-sess' as SessionId
const UI = 'ui-sess' as SessionId

const sampleOrg: OrgSnapshot = {
  connected: true,
  people: [
    { id: 'owner-demo', kind: 'human', name: 'Orsus Demo', status: 'active', title: 'Founder' },
    {
      id: 'nova',
      kind: 'agent',
      name: 'Nova',
      status: 'active',
      roleId: 'role-lead',
      model: 'claude-sonnet-4',
      state: 'working',
      perms: { '@moonweaveai/orsus-tool-fs': 'write', '@moonweaveai/orsus-tool-web': 'read' },
    },
    {
      id: 'atlas',
      kind: 'agent',
      name: 'Atlas',
      status: 'active',
      roleId: 'role-ui',
      model: 'gemini-2.5-pro',
      state: 'waiting',
      waiting: [{ id: 'inbox-1', title: 'Approve schema migration', at: Date.now() - 120_000 }],
      perms: { '@moonweaveai/orsus-tool-fs': 'read' },
    },
  ],
  teams: [
    { id: 'team-core', name: 'Core Platform', purpose: 'Platform engineering', owner: 'owner-demo' },
  ],
  roles: [
    { id: 'role-lead', name: 'Lead Engineer', team: 'team-core', desc: 'Coordinate delivery', holder: 'nova' },
    { id: 'role-ui', name: 'UI Architect', team: 'team-core', desc: 'Design Affect-UI', holder: 'atlas' },
  ],
  workSessions: [],
}

const realSwarmProjection: TeamProjection = {
  members: [
    { id: LEAD, name: 'lead', role: 'lead', phase: 'active', residentId: 'nova', displayName: 'Nova', teamId: 'team-core', teamName: 'Core Platform' },
    { id: API, name: 'atlas', role: 'teammate', phase: 'active', residentId: 'atlas', displayName: 'Atlas', teamId: 'team-core', teamName: 'Core Platform' },
    { id: UI, name: 'verifier', role: 'teammate', phase: 'active', displayName: 'Verifier' },
  ],
  tasks: [
    {
      id: 'task-1' as TeamTaskId,
      revision: 2,
      subject: 'Implement auth verifier',
      description: 'Stateless token validation',
      status: 'in_progress',
      ownerName: 'atlas',
      blockedBy: [],
      writeScopes: ['packages/api/auth', 'packages/shared/types.ts'],
      ready: false,
      writeScopeWarnings: ['write scopes overlap with task-2'],
    },
    {
      id: 'task-2' as TeamTaskId,
      revision: 1,
      subject: 'Render 15-view swarm UI',
      description: 'Theme-aware SVG views',
      status: 'pending',
      ownerName: 'verifier',
      blockedBy: ['task-1' as TeamTaskId],
      writeScopes: ['packages/client/swarm', 'packages/shared/types.ts'],
      ready: false,
      writeScopeWarnings: ['write scopes overlap with task-1'],
    },
    {
      id: 'task-3' as TeamTaskId,
      revision: 2,
      subject: 'Publish coverage artifact',
      description: 'Verify unit suites',
      status: 'completed',
      ownerName: 'lead',
      blockedBy: [],
      writeScopes: ['artifacts/coverage'],
      ready: false,
      writeScopeWarnings: [],
    },
  ],
  waves: [
    {
      id: 'wave-1' as TeamWaveId,
      label: 'Wave 1 Parallel Fan-Out',
      status: 'running',
      taskIds: ['task-1' as TeamTaskId, 'task-2' as TeamTaskId],
      memberNames: ['atlas', 'verifier'],
      parentAgent: 'lead',
      startedAt: 1000,
    },
  ],
  spans: [
    {
      id: 'span-1' as TeamSpanId,
      agentId: LEAD,
      agentName: 'lead',
      kind: 'orchestrator',
      label: 'Plan Wave 1',
      startMs: 1000,
      endMs: 1400,
      durationMs: 400,
      tokenIn: 900,
      tokenOut: 320,
      status: 'ok',
      depth: 0,
    },
    {
      id: 'span-2' as TeamSpanId,
      parentSpanId: 'span-1' as TeamSpanId,
      agentId: API,
      agentName: 'atlas',
      kind: 'worker',
      label: 'Refactor auth verifier',
      startMs: 1450,
      endMs: 3100,
      durationMs: 1650,
      tokenIn: 2100,
      tokenOut: 1100,
      status: 'running',
      depth: 1,
    },
    {
      id: 'span-3' as TeamSpanId,
      parentSpanId: 'span-1' as TeamSpanId,
      agentId: UI,
      agentName: 'verifier',
      kind: 'handoff',
      label: 'Context handoff to verifier',
      startMs: 1600,
      endMs: 1950,
      durationMs: 350,
      tokenIn: 620,
      tokenOut: 180,
      status: 'ok',
      depth: 2,
    },
  ],
  handoffs: [
    {
      id: 'ho-1' as TeamHandoffId,
      fromAgent: 'lead',
      toAgent: 'atlas',
      timestamp: 1420,
      taskId: 'task-1' as TeamTaskId,
      packet: {
        objective: 'Implement stateless verifier with strict error codes',
        constraints: ['No external dependencies'],
        keyFacts: ['14 existing rejection specs'],
        artifactPaths: ['packages/api/auth/src/verify.ts'],
        tokenBudget: 3500,
        compressionRatio: 0.86,
        droppedNoiseSummary: 'Dropped 15 raw build messages',
      },
    },
  ],
  insights: [
    {
      id: 'ins-1' as TeamInsightId,
      key: 'auth.hmac-decision',
      kind: 'decision',
      summary: 'Stateless HMAC removes lock contention.',
      authorAgent: 'atlas',
      confidence: 0.95,
      tags: ['auth', 'perf'],
      linksTo: ['scope.shared-types'],
      timestamp: 2000,
      revision: 1,
    },
    {
      id: 'ins-2' as TeamInsightId,
      key: 'scope.shared-types',
      kind: 'risk',
      summary: 'packages/shared/types.ts is touched by both workers.',
      authorAgent: 'lead',
      confidence: 0.9,
      tags: ['scope'],
      linksTo: ['auth.hmac-decision'],
      timestamp: 2200,
      revision: 1,
    },
  ],
  stateTransitions: [
    { agentName: 'lead', from: 'idle', to: 'planning', timestamp: 1000, reason: 'Plan DAG' },
    { agentName: 'atlas', from: 'idle', to: 'executing', timestamp: 1450, reason: 'Run auth task' },
    { agentName: 'verifier', from: 'idle', to: 'waiting', timestamp: 1500, reason: 'Blocked by task-1' },
  ],
}

describe('swarm model and composer chip', () => {
  it('prefers the current default team name over a stored member name', () => {
    const team = { ...sampleOrg.teams[0]!, isDefault: true, name: 'Core Squad' }
    const projection: TeamProjection = {
      ...realSwarmProjection,
      members: realSwarmProjection.members.map(member => ({ ...member, teamId: team.id, teamName: '默认' })),
    }
    const model = deriveSwarmViewModel(projection, new Map(), new Map(), false, { ...sampleOrg, teams: [team] })
    expect(model.agents.find(agent => agent.sessionId === LEAD)).toMatchObject({
      teamId: team.id, teamName: 'Core Squad',
    })
  })

  it('resolves the owner name of a team member from the Org directory when no Org agent is matched', () => {
    const team: TeamProjection = {
      members: [{ id: LEAD, name: 'lead', role: 'lead', phase: 'active', ownerId: 'owner-demo' }],
      tasks: [],
    }
    const ownerOnlyOrg: OrgSnapshot = { ...sampleOrg, people: [sampleOrg.people[0]!], teams: [], roles: [] }
    const model = deriveSwarmViewModel(team, new Map([[LEAD, false]]), new Map(), false, ownerOnlyOrg)
    expect(model.agents[0]).toMatchObject({ displayName: 'Coordinator', ownerId: 'owner-demo', ownerName: 'Orsus Demo' })
  })

  it('does not hijack orgAgents[0] for an unbound lead and merges only when bound via workSessions, removing literal "lead" labels', () => {
    const historicalTeam: TeamProjection = {
      members: [
        { id: LEAD, name: 'lead', role: 'lead', phase: 'active' },
        { id: API, name: 'atlas', role: 'teammate', phase: 'active', residentId: 'atlas', displayName: 'Atlas' },
      ],
      tasks: [
        {
          id: 't-hist' as TeamTaskId,
          revision: 1,
          subject: 'Synthesize final report',
          description: '',
          status: 'completed',
          ownerName: 'lead',
          blockedBy: [],
          writeScopes: ['docs/report.md'],
          ready: false,
          writeScopeWarnings: [],
        },
      ],
      spans: [
        {
          id: 'sp-hist' as TeamSpanId,
          agentId: LEAD,
          agentName: 'lead',
          kind: 'orchestrator',
          label: 'Coordinate run',
          startMs: 1000,
          endMs: 1500,
          durationMs: 500,
          tokenIn: 200,
          tokenOut: 80,
          status: 'ok',
          depth: 0,
        },
      ],
      handoffs: [
        {
          id: 'ho-hist' as TeamHandoffId,
          fromAgent: 'lead',
          toAgent: 'atlas',
          timestamp: 1200,
          packet: {
            objective: 'Verify UI',
            constraints: [],
            keyFacts: [],
            artifactPaths: [],
            tokenBudget: 1000,
            compressionRatio: 0.5,
            droppedNoiseSummary: '',
          },
        },
      ],
      stateTransitions: [
        { agentName: 'lead', from: 'idle', to: 'executing', timestamp: 1000, reason: 'start' },
      ],
    }

    // Without a residentId or workSession binding, the lead stays Coordinator and never hijacks orgAgents[0] (Nova).
    const unboundModel = deriveSwarmViewModel(historicalTeam, new Map(), new Map(), false, sampleOrg)
    expect(unboundModel.agents).toHaveLength(3)
    expect(unboundModel.agents.map(a => a.displayName)).toEqual(['Coordinator', 'Atlas', 'Nova'])
    expect(unboundModel.spans[0]?.agentName).toBe('Coordinator')
    expect(unboundModel.handoffs[0]?.fromAgent).toBe('Coordinator')
    expect(unboundModel.stateTransitions[0]?.agentName).toBe('Coordinator')
    expect(unboundModel.tasks[0]?.ownerName).toBe('Coordinator')
    expect(unboundModel.scopeMatrix[0]?.owners).toEqual(['Coordinator'])

    // When bound to Nova via the active Space's workSessions, the lead merges cleanly into Nova.
    const boundOrg: OrgSnapshot = {
      ...sampleOrg,
      workSessions: [{ id: 'ws-lead', sessionId: LEAD, agent: 'nova', status: 'running' }],
    }
    const boundModel = deriveSwarmViewModel(historicalTeam, new Map(), new Map(), false, boundOrg)
    expect(boundModel.agents).toHaveLength(2)
    expect(boundModel.agents.map(a => a.displayName)).toEqual(['Nova', 'Atlas'])
    expect(boundModel.spans[0]?.agentName).toBe('Nova')
    expect(boundModel.handoffs[0]?.fromAgent).toBe('Nova')
    expect(boundModel.stateTransitions[0]?.agentName).toBe('Nova')
    expect(boundModel.tasks[0]?.ownerName).toBe('Nova')
    expect(boundModel.scopeMatrix[0]?.owners).toEqual(['Nova'])
  })

  it('excludes leadResidentId from buildSwarmPromptDirective delegated worker roster', () => {
    const mode = { enabled: true, selectedAgentIds: [] as string[] }
    const withMultiple = buildSwarmPromptDirective('Plan the release', mode, sampleOrg, 'nova')
    expect(withMultiple).not.toContain('resident_id="nova"')
    expect(withMultiple).toContain('resident_id="atlas"')
    expect(withMultiple).toContain('Never spawn yourself')

    const singleOrg: OrgSnapshot = {
      ...sampleOrg,
      people: sampleOrg.people.filter(p => p.id === 'nova'),
    }
    const onlyLead = buildSwarmPromptDirective('Analyze summer anime', mode, singleOrg, 'nova')
    expect(onlyLead).not.toContain('resident_id="nova"')
    expect(onlyLead).toContain('Specialized Workers')
  })
})

describe('SwarmComposerChip inside conversation.input.left', () => {
  const t = makeTranslate(en, commonEn)
  const workspaces = (archivedSessionIds: readonly SessionId[] = []) => bindSnapshotSelector(createSnapshotStore({
    archivedSessionIds,
  })) as ComponentProps<typeof SwarmComposerChip>['useWorkspaces']

  it('offers an archived Session no Swarm mode', () => {
    render(
      <SwarmComposerChip
        sessionId={LEAD}
        useWorkspaces={workspaces([LEAD])}
        useSwarmModes={bindSnapshotSelector(createSwarmModeRegistry().store)}
        useOrg={bindSnapshotSelector(createSnapshotStore<OrgSnapshot>(sampleOrg))}
        setSwarmEnabled={vi.fn()} setSwarmCrew={vi.fn()} toggleSwarmAgent={vi.fn()} openSplitPane={vi.fn()} openOrgPage={vi.fn()}
        t={t}
      />,
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('offers a viewer of the Space no Swarm mode', () => {
    const orgStore = createSnapshotStore<OrgSnapshot>({
      ...sampleOrg, people: [...sampleOrg.people, { id: 'me', kind: 'human', name: 'Me', status: 'active', self: true, spaceRole: 'guest' }],
    })
    render(
      <SwarmComposerChip
        sessionId={LEAD}
        useWorkspaces={workspaces()}
        useSwarmModes={bindSnapshotSelector(createSwarmModeRegistry().store)}
        useOrg={bindSnapshotSelector(orgStore)}
        setSwarmEnabled={vi.fn()} setSwarmCrew={vi.fn()} toggleSwarmAgent={vi.fn()} openSplitPane={vi.fn()} openOrgPage={vi.fn()}
        t={t}
      />,
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('takes over the stored mode of a Session once and forgets a team that is no longer chosen', () => {
    const modes = createSwarmModeRegistry()
    expect(modes.adopt(LEAD, { enabled: false })).toBe(false)
    expect(modes.adopt(LEAD, { enabled: true, selectedAgentIds: ['nova'], teamId: 'team-core' })).toBe(true)
    expect(modes.get(LEAD)).toMatchObject({ enabled: true, selectedAgentIds: ['nova'], teamId: 'team-core' })
    modes.setCrew(LEAD, ['atlas'])
    expect(modes.get(LEAD).selectedAgentIds).toEqual(['atlas'])
    expect(modes.get(LEAD).teamId).toBeUndefined()
    // A stored row that arrives later does not undo what the person set in this window.
    modes.setEnabled(LEAD, false)
    expect(modes.adopt(LEAD, { enabled: true })).toBe(false)
    expect(modes.get(LEAD).enabled).toBe(false)
  })

  it('toggles Swarm mode, lists real Org Resident agents, and opens split view', () => {
    const modes = createSwarmModeRegistry()
    const orgStore = createSnapshotStore<OrgSnapshot>(sampleOrg)
    const openSplitPane = vi.fn()
    const openOrgPage = vi.fn()

    render(
      <SwarmComposerChip
        sessionId={LEAD}
        useWorkspaces={workspaces()}
        useSwarmModes={bindSnapshotSelector(modes.store)}
        useOrg={bindSnapshotSelector(orgStore)}
        setSwarmEnabled={(id, on) => { act(() => { modes.setEnabled(id, on) }) }}
        setSwarmCrew={(id, ids, teamId) => { act(() => { modes.setCrew(id, ids, teamId) }) }}
        toggleSwarmAgent={(id, agentId) => { act(() => { modes.toggleAgent(id, agentId) }) }}
        openSplitPane={openSplitPane}
        openOrgPage={openOrgPage}
        t={t}
      />,
    )

    const trigger = screen.getByRole('button', { name: en['composer.chipAria'] })
    expect(trigger.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Nova')).toBeTruthy()
    expect(screen.getByText('Atlas')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Nova/u }))
    expect(modes.get(LEAD).selectedAgentIds).toEqual(['nova'])

    // Escape that belongs to an input method leaves the picker open.
    fireEvent.keyDown(document, { key: 'Escape', keyCode: 229 })
    expect(screen.getByText('Atlas')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en['composer.openSplit'] }))
    expect(openSplitPane).toHaveBeenCalledOnce()

    // The ordinary Escape key closes the picker.
    if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: en['composer.title'] })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en['composer.title'] })).toBeNull()
  })
})

describe('SwarmPage unified Org Observatory & multi-surface launcher', () => {
  const t = makeTranslate(en, commonEn)

  function makePageProps(
    projections: SessionListState['projectionsBySession'],
    summaries: Record<SessionId, SessionSummary> = {},
    org: OrgSnapshot = sampleOrg,
  ) {
    const sessions = createSnapshotStore<SessionListState>({
      ids: Object.keys(summaries) as SessionId[],
      byId: summaries,
      phase: 'ready',
      projectionsBySession: projections,
    })
    const statuses = createSnapshotStore<SessionStatusSnapshot>(new Map())
    const orgStore = createSnapshotStore<OrgSnapshot>(org)
    const openOrgPage = vi.fn()
    const openSession = vi.fn()
    const props = {
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: bindSnapshotSelector(statuses),
      useOrg: bindSnapshotSelector(orgStore),
      openOrgPage,
      openSession,
      t,
    } as SwarmPageProps
    return { props, openOrgPage, openSession, orgStore }
  }

  it('localizes the default team in the scope tabs and shows its new name after a rename', () => {
    const team = { ...sampleOrg.teams[0]!, isDefault: true }
    const { props, orgStore } = makePageProps({}, {}, {
      ...sampleOrg,
      teams: [{ ...team, name: '默认', nameKey: 'team.default' }, { id: 'design', name: 'Design', purpose: '' }],
    })
    render(<SwarmPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en['cluster.allTeams'] }))
    expect(screen.getByRole('menuitemradio', { name: 'Default' })).toBeTruthy()
    expect(screen.getByRole('menuitemradio', { name: 'Design' })).toBeTruthy()

    act(() => {
      orgStore.set({ ...sampleOrg, teams: [{ ...team, name: 'Core Squad' }] })
    })
    expect(screen.getByRole('menuitemradio', { name: 'Core Squad' })).toBeTruthy()
    expect(screen.queryByRole('menuitemradio', { name: 'Default' })).toBeNull()
  })

  it('offers only the all-teams scope when the Org source is absent', () => {
    const { props } = makePageProps({})
    const { useOrg: _useOrg, ...withoutOrg } = props
    render(<SwarmPage {...withoutOrg} />)
    fireEvent.click(screen.getByRole('button', { name: en['cluster.allTeams'] }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual([en['cluster.allTeams']])
  })

  it('renders Live / Map / Queue tabs, chosen agent detail panel, and grouped Details sheet for Org entities', async () => {
    const { props, openOrgPage } = makePageProps({})
    const { container } = render(<SwarmPage {...props} />)

    expect(container.querySelector('[data-swarm-page]')).not.toBeNull()
    expect(screen.getByRole('tab', { name: en['cluster.tabLive'] }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getAllByText('Nova').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Atlas').length).toBeGreaterThan(0)
    expect(openOrgPage).not.toHaveBeenCalled()

    // No top-level duplicate Harness Fleet tab or preview toggle on the rebuilt page.
    expect(container.querySelector('[data-swarm-tab="harness-fleet"]')).toBeNull()
    expect(container.querySelector('[data-page-tab="harness-fleet"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['cluster.detailsMenu'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['cluster.detailsGovernance'] }))
    expect(screen.getByRole('dialog', { name: en['cluster.detailsMenu'] })).toBeTruthy()
    expect(screen.getAllByText('Core Platform').length).toBeGreaterThan(0)
  })

  it('lists sessions that carry team activity as runs, newest first, and skips sessions without a team', () => {
    const summary = (id: SessionId, displayTitle: string, updatedAt: number, running: boolean): SessionSummary => ({
      id, displayTitle, updatedAt, running, retainedBy: {}, blank: false,
    })
    const quiet: TeamProjection = {
      ...realSwarmProjection,
      members: [realSwarmProjection.members[0]!],
      tasks: [],
      waves: [],
      handoffs: [],
      insights: [],
    }
    const { props } = makePageProps(
      {
        [LEAD]: { state: 'ready', error: null, values: { agentTeam: realSwarmProjection } },
        [API]: { state: 'ready', error: null, values: { agentTeam: quiet } },
        [UI]: { state: 'ready', error: null, values: {} },
      },
      {
        [LEAD]: summary(LEAD, 'Refactor auth', 20, true),
        [API]: summary(API, 'Idle team', 10, false),
        [UI]: summary(UI, 'No team', 5, false),
      },
    )
    render(<SwarmPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en['cluster.allTeams'] }))
    expect(screen.getByRole('menuitemradio', { name: 'Refactor auth' })).toBeTruthy()
    expect(screen.queryByText('Idle team')).toBeNull()
    expect(screen.queryByText('No team')).toBeNull()
  })

  it('registers the Swarm breadcrumb trail and refreshes it when the locale changes', async () => {
    const ctx = new Context()
    const withdraw = vi.fn()
    const register = vi.fn((_panel: string, _source: { getSnapshot(): readonly { label: string }[] }) => withdraw)
    ctx.provide('layout' as never, { selectPanel: vi.fn() } as never)
    ctx.provide('sessions', { binding: () => undefined, create: vi.fn() })
    ctx.provide('remote', { $mount: async () => async () => undefined } as never)
    ctx.provide('uiWorkspace', { openSession: vi.fn() } as never)
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    ctx.provide('breadcrumbs' as never, { register } as never)
    await ctx.plugin(SlotRegistry).await()
    ctx.slots.register({
      name: 'root',
      children: {
        main: { kind: 'keyed', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
        'conversation.session.header.actions': { kind: 'list', scope: 'session' },
        'conversation.input.left': { kind: 'list', scope: 'session' },
      },
    } as never, () => null)

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()

    expect(register).toHaveBeenCalledTimes(1)
    const [panel, source] = register.mock.calls[0]!
    expect(panel).toBe(SWARM_PANEL_ID)
    expect(source.getSnapshot().map(crumb => crumb.label)).toEqual([en['nav.group'], en['nav.swarm']])

    await fiber.dispose()
    expect(withdraw).toHaveBeenCalledTimes(1)
  })

  it('isolates SwarmPage runs per Space (#16b) showing 0 runs in clean Personal Space and resets selectedRunId on Space switch', async () => {
    const summary = (id: SessionId, displayTitle: string, updatedAt: number, cwd: string): SessionSummary => ({
      id, displayTitle, updatedAt, running: true, retainedBy: {}, blank: false, cwd,
    })
    const sessions = createSnapshotStore<SessionListState>({
      ids: [LEAD],
      byId: {
        [LEAD]: summary(LEAD, 'Test Space Swarm', 200, '/home/.orsus/workspaces/test'),
      },
      phase: 'ready',
      projectionsBySession: {
        [LEAD]: { state: 'ready', error: null, values: { agentTeam: realSwarmProjection } },
      },
    })
    const statuses = createSnapshotStore<SessionStatusSnapshot>(new Map())
    const orgStore = createSnapshotStore<OrgSnapshot>(sampleOrg)
    const spaceScopeStore = createSnapshotStore<SwarmSpaceScope>({
      activeSpaceId: 'space-test',
      boundSessionIds: new Set([LEAD]),
      foreignSessionIds: new Set(),
      allowedWorkspacePaths: ['/home/.orsus/workspaces/test'],
      foreignWorkspacePaths: ['/home/.orsus/workspaces/personal'],
    })

    const props = {
      useSessions: bindSnapshotSelector(sessions),
      useSessionStatus: bindSnapshotSelector(statuses),
      useOrg: bindSnapshotSelector(orgStore),
      useSpaceScope: bindSnapshotSelector(spaceScopeStore),
      openOrgPage: vi.fn(),
      openSession: vi.fn(),
      t,
    } as SwarmPageProps

    render(<SwarmPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en['cluster.allTeams'] }))
    expect(screen.getByRole('menuitemradio', { name: 'Test Space Swarm' })).toBeTruthy()

    // Switch to clean Personal Space: 0 agents, 0 workSessions, empty workspace.
    act(() => {
      orgStore.set({ ...EMPTY_ORG_SNAPSHOT, connected: true })
      spaceScopeStore.set({
        activeSpaceId: 'space-personal',
        boundSessionIds: new Set(),
        foreignSessionIds: new Set([LEAD]),
        allowedWorkspacePaths: ['/home/.orsus/workspaces/personal'],
        foreignWorkspacePaths: ['/home/.orsus/workspaces/test'],
      })
    })

    expect(screen.queryByText('Test Space Swarm')).toBeNull()
    expect(screen.getByText(en['cluster.liveEmptyTitle'])).toBeTruthy()
  })

  it('follows the scope menu to a team and a run, and opens the sessions of that run', () => {
    const projections = { [LEAD]: { state: 'ready' as const, error: null, values: { agentTeam: realSwarmProjection } } }
    const summaries = {
      [LEAD]: { id: LEAD, displayTitle: 'Release run', updatedAt: 1, running: true, blank: false, retainedBy: {} } as SessionSummary,
    }
    const { props, openSession } = makePageProps(projections, summaries)
    render(<SwarmPage {...props} />)
    const pickScope = (currentLabel: string, targetName: string): void => {
      fireEvent.click(screen.getByRole('button', { name: currentLabel }))
      const role = targetName === en['page.openSession'] ? 'menuitem' : 'menuitemradio'
      fireEvent.click(screen.getByRole(role, { name: targetName }))
    }
    pickScope(en['cluster.allTeams'], 'Core Platform')
    expect(screen.getByRole('button', { name: 'Core Platform' })).toBeTruthy()
    pickScope('Core Platform', en['cluster.allTeams'])
    expect(screen.getByRole('button', { name: en['cluster.allTeams'] })).toBeTruthy()
    pickScope(en['cluster.allTeams'], 'Release run')
    expect(screen.getByRole('button', { name: 'Release run' })).toBeTruthy()
    pickScope('Release run', en['page.openSession'])
    expect(openSession).toHaveBeenCalledWith(LEAD)

    openSession.mockClear()
    const apiLane = document.querySelector<HTMLElement>('[data-lane-agent] button')!
    fireEvent.doubleClick(apiLane)
    expect(openSession).toHaveBeenCalled()
  })

  it('selects an agent on Live and opens its session from the detail header', () => {
    const projections = { [LEAD]: { state: 'ready' as const, error: null, values: { agentTeam: realSwarmProjection } } }
    const summaries = {
      [LEAD]: { id: LEAD, displayTitle: 'Release run', updatedAt: 1, running: true, blank: false, retainedBy: {} } as SessionSummary,
    }
    const { props, openSession } = makePageProps(projections, summaries)
    const timeline = createSnapshotStore(EMPTY_SWARM_TIMELINE_STATE)
    render(<SwarmPage {...props} useTimeline={bindSnapshotSelector(timeline) as never} timelineActions={{} as never} />)
    fireEvent.click(screen.getAllByText('Verifier')[0]!.closest('button')!)
    fireEvent.click(screen.getByRole('button', { name: en['page.openSession'] }))
    expect(openSession).toHaveBeenCalledWith(LEAD, UI)
  })

  it('maps legacy #/cluster/detail hash to Live + Execution trace Details dialog and keeps unspawned agents closed', () => {
    const wave = (id: string, name: string) => ({
      id, name, activeWave: { waveId: `${id}-wave`, status: 'running', steps: [{ stepId: `${id}-step`, assigneeId: 'nova', status: 'running' }] },
    })
    const { props, openSession } = makePageProps({}, {}, { ...sampleOrg, groups: [wave('grp-a', 'Release'), wave('grp-b', 'Support')] })
    window.history.replaceState(null, '', '#/cluster/detail')
    render(<SwarmPage {...props} />)
    expect(screen.getByRole('dialog', { name: en['cluster.detailsMenu'] })).toBeTruthy()
    cleanup()

    window.history.replaceState(null, '', '#/')
    const idle = makePageProps({})
    render(<SwarmPage {...idle.props} />)
    fireEvent.click(screen.getAllByText('Atlas')[0]!.closest('button')!)
    expect(idle.openSession).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()
  })

  it('maps legacy tab=org in ui state onto the Map tab', () => {
    const { props } = makePageProps({})
    const ui = createSnapshotStore({ activeEntryId: null, selectedRunId: null, activeView: 'org', tab: 'org' as const })
    render(<SwarmPage {...props} useUi={bindSnapshotSelector(ui) as never} />)
    expect(screen.getByRole('tab', { name: en['cluster.tabMap'] }).getAttribute('aria-selected')).toBe('true')
  })

  it('invites starting a mission when no agents exist yet', () => {
    const { props } = makePageProps({}, {}, { ...sampleOrg, people: [], roles: [] })
    render(<SwarmPage {...props} />)
    expect(screen.getByText(en['cluster.liveEmptyTitle'])).toBeTruthy()
    expect(screen.getByText(en['cluster.inviteDetail'])).toBeTruthy()
  })

  it('says that the chosen status hides the agents, and shows all of them again', () => {
    const { props } = makePageProps({})
    render(<SwarmPage {...props} />)
    fireEvent.click(screen.getByRole('button', { name: '0 working' }))
    expect(screen.getByText(en['cluster.noneInStatusTitle'])).toBeTruthy()
    expect(screen.queryByText(en['cluster.liveEmptyTitle'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['cluster.showAll'] }))
    expect(screen.queryByText(en['cluster.noneInStatusTitle'])).toBeNull()
    expect(screen.getAllByText('Atlas').length).toBeGreaterThan(0)
  })

  it('switches Live, Map, Queue, and Details sections from URL hashes and tabs', () => {
    const { props } = makePageProps({}, {}, {
      ...sampleOrg,
      tasks: [
        { id: 'T-1', title: 'Ship it', status: 'progress', assignee: 'atlas', project: 'p1' },
        { id: 'T-2', title: 'Blocked one', status: 'todo', assignee: 'atlas', project: 'p1', blocked: true, blockedBy: ['T-1'] },
        { id: 'T-3', title: 'Done one', status: 'done', assignee: 'atlas', project: 'p1' },
        { id: 'T-4', title: 'Archived project', status: 'todo', assignee: 'atlas', project: 'p2' },
      ],
      projects: [{ id: 'p1', status: 'active' }, { id: 'p2', status: 'archived' }],
      people: [{ id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active', waiting: [{ id: 'w1', title: 'Approve push', at: 1 }] }],
    })
    window.history.replaceState(null, '', '#/cluster/queue')
    render(<SwarmPage {...props} />)
    expect(screen.getByRole('tab', { name: en['cluster.tabQueue'] }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Ship it')).toBeTruthy()
    expect(screen.getByText('Blocked one')).toBeTruthy()
    expect(screen.queryByText('Archived project')).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: en['cluster.tabLive'] }))
    expect(screen.getAllByText('Approve push').length).toBeGreaterThan(0)

    act(() => { window.history.replaceState(null, '', '#/cluster/crew'); window.dispatchEvent(new HashChangeEvent('hashchange')) })
    expect(screen.getByRole('tab', { name: en['cluster.tabMap'] }).getAttribute('aria-selected')).toBe('true')

    act(() => { window.history.replaceState(null, '', '#/cluster/memory'); window.dispatchEvent(new HashChangeEvent('hashchange')) })
    expect(screen.getByRole('dialog', { name: en['cluster.detailsMenu'] })).toBeTruthy()
    window.history.replaceState(null, '', '#/')
  })
})

describe('recorded history healing and plugin registration', () => {
  const t = makeTranslate(en, commonEn)
  it('resolves lead identity from workSessions, clamps legacy long span labels', () => {
    const longLabel = 'Investigate every single edge case across the distributed telemetry pipeline and summarize all findings in detail for the team'
    const orgWithWorkSession: OrgSnapshot = {
      ...sampleOrg,
      workSessions: [{ id: 'ws-1', sessionId: LEAD, agent: 'nova', status: 'running' }],
    }
    const unboundLeadTeam: TeamProjection = {
      members: [{ id: LEAD, name: 'lead', role: 'lead', phase: 'active' }],
      tasks: [],
      spans: [
        {
          id: 'sp-long' as TeamSpanId,
          agentId: LEAD,
          agentName: 'lead',
          kind: 'worker',
          label: longLabel,
          startMs: 1000,
          endMs: 1500,
          durationMs: 500,
          tokenIn: 100,
          tokenOut: 50,
          status: 'ok',
          depth: 1,
        },
      ],
    }
    const model = deriveSwarmViewModel(
      unboundLeadTeam,
      new Map([[LEAD, false]]),
      new Map([[LEAD, 'gpt-4o-mini']]),
      false,
      orgWithWorkSession,
    )
    expect(model.agents[0]).toMatchObject({
      displayName: 'Nova',
      avatarSeed: 'nova',
      roleTitle: 'Lead Engineer',
      model: 'gpt-4o-mini',
    })
    expect(model.spans[0]!.label.length).toBeLessThanOrEqual(48)
    expect(model.spans[0]!.label.endsWith('…')).toBe(true)

  })

  it('self-heals historical duplicate Lead assignments into concise description-based workers and repairs self-handoffs', () => {
    const singleResidentOrg: OrgSnapshot = {
      connected: true,
      people: [
        { id: 'res-test-role', kind: 'agent', name: 'test role', status: 'active', model: 'deepseek-chat', state: 'working' },
      ],
      teams: [],
      roles: [],
      workSessions: [{ id: 'ws-lead', sessionId: LEAD, agent: 'res-test-role', status: 'running' }],
    }
    const longObjective = '调查并整理 2026 年夏季新番完整清单，涵盖放送时间、制作公司、声优阵容、原作类型以及首播口碑。'.repeat(6)
    const duplicateHistoricalTeam: TeamProjection = {
      members: [
        { id: LEAD, name: 'lead', role: 'lead', phase: 'active', residentId: 'res-test-role', displayName: 'test role' },
        {
          id: API,
          name: 'test-role',
          role: 'teammate',
          phase: 'active',
          residentId: 'res-test-role',
          displayName: 'test role',
          description: '夏季新番研究员：调查并整理2026年夏季新番列表与口碑数据',
        },
      ],
      tasks: [
        {
          id: 'task-summer' as TeamTaskId,
          revision: 1,
          subject: '夏季新番调查',
          description: '整理2026年夏季新番',
          status: 'completed',
          ownerName: 'test-role',
          blockedBy: [],
          writeScopes: [],
          ready: false,
          writeScopeWarnings: [],
        },
      ],
      waves: [
        {
          id: 'wave-dup' as TeamWaveId,
          label: 'Wave 1',
          status: 'completed',
          taskIds: ['task-summer' as TeamTaskId],
          memberNames: ['test-role'],
          parentAgent: 'lead',
          startedAt: 1000,
          endedAt: 2500,
        },
      ],
      spans: [
        {
          id: 'sp-lead' as TeamSpanId,
          agentId: LEAD,
          agentName: 'lead',
          kind: 'orchestrator',
          label: 'Plan Wave 1',
          startMs: 1000,
          endMs: 1200,
          durationMs: 200,
          tokenIn: 100,
          tokenOut: 50,
          status: 'ok',
          depth: 0,
        },
        {
          id: 'sp-worker' as TeamSpanId,
          parentSpanId: 'sp-lead' as TeamSpanId,
          agentId: API,
          agentName: 'test role',
          kind: 'worker',
          label: '夏季新番调查',
          startMs: 1250,
          endMs: 2500,
          durationMs: 1250,
          tokenIn: 400,
          tokenOut: 300,
          status: 'ok',
          depth: 1,
        },
      ],
      handoffs: [
        {
          id: 'ho-dup-1' as TeamHandoffId,
          fromAgent: 'test role',
          toAgent: 'test role',
          timestamp: 1220,
          taskId: 'task-summer' as TeamTaskId,
          packet: {
            objective: longObjective,
            constraints: ['必须覆盖日本电视台首播日期与制作公司全称以便横向比较'],
            keyFacts: ['2026 年 7 月新番共计超过 45 部作品'],
            artifactPaths: ['reports/2026-summer-anime-catalog-and-reception-analysis.md'],
            openQuestions: ['是否需要单独统计流媒体独占番剧？'],
            tokenBudget: 4000,
            compressionRatio: 0.82,
            droppedNoiseSummary: 'Dropped raw search chatter',
          },
        },
      ],
      stateTransitions: [
        { agentName: 'lead', from: 'idle', to: 'executing', timestamp: 1000 },
        { agentName: 'test-role', from: 'idle', to: 'done', timestamp: 2500 },
      ],
    }

    const model = deriveSwarmViewModel(duplicateHistoricalTeam, new Map(), new Map(), false, singleResidentOrg, t)
    expect(model.agents).toHaveLength(2)
    expect(model.agents[0]).toMatchObject({
      role: 'lead',
      residentId: 'res-test-role',
      displayName: 'test role',
    })
    expect(model.agents[1]).toMatchObject({
      role: 'teammate',
      displayName: '夏季新番研究员',
      avatarSeed: `member:${API}`,
      roleTitle: en['swarm.subagentRole'],
      fromOrg: false,
    })
    expect(model.agents[1]?.residentId).toBeUndefined()
    expect(model.handoffs[0]?.fromAgent).toBe('test role')
    expect(model.handoffs[0]?.toAgent).toBe('夏季新番研究员')
    expect(model.spans.find(sp => sp.id === 'sp-worker')?.agentName).toBe('夏季新番研究员')
    expect(model.waves[0]?.memberNames).toEqual(['夏季新番研究员'])
    expect(model.tasks[0]?.ownerName).toBe('夏季新番研究员')

    // Render Agent Handoff view and verify long objective clamp + expand/collapse toggle & openQuestions chips
  })

  it('self-heals completed historical swarm spans/waves, clamps endMs, derives done machineState', () => {
    const staleHistoricalTeam: TeamProjection = {
      members: [
        { id: LEAD, name: 'lead', role: 'lead', phase: 'active', residentId: 'nova', displayName: 'Nova' },
        { id: API, name: 'summer', role: 'teammate', phase: 'active', displayName: '夏番研究员' },
        { id: UI, name: 'autumn', role: 'teammate', phase: 'failed', displayName: '秋番研究员', error: 'timeout' },
      ],
      tasks: [
        {
          id: 'task-s' as TeamTaskId,
          revision: 2,
          subject: '2026 夏番·秋番',
          description: 'Research summer and autumn anime',
          status: 'in_progress',
          ownerName: 'summer',
          blockedBy: [],
          writeScopes: ['docs/summer.md'],
          ready: false,
          writeScopeWarnings: [],
        },
      ],
      waves: [
        {
          id: 'wave-stale' as TeamWaveId,
          label: 'Wave 1',
          status: 'running',
          taskIds: ['task-s' as TeamTaskId],
          memberNames: ['summer'],
          parentAgent: 'lead',
          startedAt: 10_000,
        },
      ],
      spans: [
        {
          id: 'sp-lead-1' as TeamSpanId,
          agentId: LEAD,
          agentName: 'lead',
          kind: 'orchestrator',
          label: 'Plan Wave 1',
          startMs: 10_000,
          endMs: 14_000,
          durationMs: 4_000,
          tokenIn: 200,
          tokenOut: 100,
          status: 'ok',
          depth: 0,
        },
        {
          id: 'sp-stale-worker' as TeamSpanId,
          parentSpanId: 'sp-lead-1' as TeamSpanId,
          agentId: API,
          agentName: '夏番研究员',
          kind: 'worker',
          label: '2026 夏番·秋番',
          startMs: 12_000,
          tokenIn: 500,
          tokenOut: 300,
          status: 'running',
          depth: 1,
        },
        {
          id: 'sp-overlap-worker' as TeamSpanId,
          parentSpanId: 'sp-lead-1' as TeamSpanId,
          agentId: API,
          agentName: '夏番研究员',
          kind: 'synthesis',
          label: 'Synthesize 2026',
          startMs: 13_000,
          endMs: 22_000,
          durationMs: 9_000,
          tokenIn: 300,
          tokenOut: 150,
          status: 'ok',
          depth: 1,
        },
        {
          id: 'sp-failed-worker' as TeamSpanId,
          parentSpanId: 'sp-lead-1' as TeamSpanId,
          agentId: UI,
          agentName: '秋番研究员',
          kind: 'worker',
          label: '秋番采集',
          startMs: 12_500,
          tokenIn: 100,
          tokenOut: 0,
          status: 'running',
          depth: 1,
        },
      ],
      stateTransitions: [
        { agentName: 'lead', from: 'idle', to: 'planning', timestamp: 10_000 },
        { agentName: 'lead', from: 'planning', to: 'executing', timestamp: 11_000 },
        { agentName: 'summer', from: 'idle', to: 'executing', timestamp: 12_000 },
      ],
    }

    const model = deriveUnifiedSwarmModel({
      team: staleHistoricalTeam,
      org: { ...sampleOrg, people: sampleOrg.people.filter(p => p.id === 'nova') },
      liveRunning: new Map([[LEAD, false], [API, false], [UI, false]]),
      activeRunCount: 0,
      t,
    })

    expect(model.orgCounts.activeRuns).toBe(0)
    expect(model.sessionEnded).toBe(true)
    expect(model.timelineStartMs).toBe(10_000)
    expect(model.timelineEndMs).toBe(22_000)
    expect(model.spans.every(span => span.status !== 'running')).toBe(true)
    expect(model.spans.every(span => span.endMs === undefined || span.endMs <= 22_000)).toBe(true)
    expect(model.spans.find(s => s.id === 'sp-stale-worker')?.status).toBe('ok')
    expect(model.spans.find(s => s.id === 'sp-failed-worker')?.status).toBe('error')
    expect(model.waves[0]?.status).toBe('completed')

    // deriveMachineState marks completed inactive agents as done (loopPhase: reflect) instead of idle/executing.
    const leadNode = model.agents.find(a => a.id === LEAD)
    const summerNode = model.agents.find(a => a.id === API)
    const autumnNode = model.agents.find(a => a.id === UI)
    expect(leadNode?.machineState).toBe('done')
    expect(leadNode?.loopPhase).toBe('reflect')
    expect(summerNode?.machineState).toBe('done')
    expect(summerNode?.loopPhase).toBe('reflect')
    expect(autumnNode?.machineState).toBe('error')

    // Pack overlapping spans into non-overlapping sub-tracks.
  })

  it('registers composer chip, team panel, sidebar destination, and handles orsus:launch-org-swarm events', async () => {
    const ctx = new Context()
    const selectPanel = vi.fn()
    const openSession = vi.fn()
    const createSession = vi.fn().mockResolvedValue(LEAD)
    ctx.provide('layout' as never, { selectPanel } as never)
    ctx.provide('sessions', {
      binding: () => undefined,
      create: createSession,
      list: createSnapshotStore({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }),
      forWork: async (request: { readonly workspaceId?: string }) => ({
        sessionId: await createSession(request.workspaceId === undefined ? {} : { workspaceId: request.workspaceId }) as SessionId,
      }),
      retainInfo: () => ({
        getSnapshot: () => ({ referenceCount: 1, retainedBy: { mainView: 1 } }),
        subscribe: () => () => {},
      }),
    })
    ctx.provide('uiWorkspace', {
      openSession,
      spaceScope: {
        getSnapshot: () => ({ activeSpaceId: null, defaultWorkspaceId: null, workspaceIds: null, sessionIds: null }),
        subscribe: () => () => {},
      },
    } as never)
    ctx.provide('remote', { $mount: async () => async () => undefined } as never)
    ctx.provide('locale', new LocaleRuntime(ctx))
    await ctx.plugin(SlotRegistry).await()
    ctx.slots.register({
      name: 'root',
      children: {
        main: { kind: 'keyed', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
        'conversation.session.header.actions': { kind: 'list', scope: 'session' },
        'conversation.input.left': { kind: 'list', scope: 'session' },
      },
    } as never, () => null)

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()

    expect(ctx.slots.entries('main').some(entry => entry.options.key === SWARM_PANEL_ID)).toBe(true)
    expect(ctx.slots.entries('sidebar.panellist').some(entry => entry.options.id === SWARM_PANEL_ID)).toBe(true)
    expect(ctx.slots.entries('conversation.input.left').some(entry => entry.options.id === 'agent-team-swarm')).toBe(true)

    await act(async () => {
      window.dispatchEvent(new CustomEvent(LAUNCH_ORG_SWARM_EVENT, {
        detail: { mode: 'observatory', teamId: 'team-core', agentIds: ['nova'] },
      }))
    })
    expect(selectPanel).toHaveBeenCalledWith(SWARM_PANEL_ID)

    await act(async () => {
      window.dispatchEvent(new CustomEvent(LAUNCH_ORG_SWARM_EVENT, {
        detail: { mode: 'session', agentIds: ['nova'] },
      }))
      await Promise.resolve()
    })
    expect(openSession).toHaveBeenCalledWith(LEAD)

    // A launch the Host refuses opens the page and says why.
    selectPanel.mockClear()
    createSession.mockRejectedValueOnce(new Error('no model is set up'))
    await act(async () => {
      window.dispatchEvent(new CustomEvent(LAUNCH_ORG_SWARM_EVENT, { detail: { mode: 'session' } }))
      await Promise.resolve()
    })
    expect(selectPanel).toHaveBeenCalledWith(SWARM_PANEL_ID)
    const shownPage = ctx.slots.entries('main').find(entry => entry.options.key === SWARM_PANEL_ID)
    expect((shownPage?.inject as never as () => SwarmPageInjected)().hooks?.cluster?.getSnapshot().error).toBe('no model is set up')

    // The page's detail panel opens an agent's org profile and adds a team member to the org.
    const openPeek = vi.fn()
    const actWorkspace = vi.fn().mockResolvedValue({ ok: true, value: 'res-adopted-1' })
    const loadWorkspace = vi.fn().mockResolvedValue(undefined)
    ctx.provide('sidePeek' as never, { open: openPeek } as never)
    ctx.provide('workspaceStore' as never, {
      getSnapshot: () => ({
        link: 'live',
        kinds: {
          person: {
            items: sampleOrg.people,
          },
          team: { items: sampleOrg.teams },
          role: { items: sampleOrg.roles },
          session: { items: [] },
        },
      }),
      subscribe: () => () => undefined,
      load: loadWorkspace,
      act: actWorkspace,
    } as never)
    await Promise.resolve()

    const page = ctx.slots.entries('main').find(entry => entry.options.key === SWARM_PANEL_ID)
    const { clusterActions } = (page?.inject as never as () => SwarmPageInjected)()
    act(() => { clusterActions?.configureAgent('nova') })
    expect(selectPanel).toHaveBeenCalledWith('org-chart')
    expect(openPeek).toHaveBeenCalledWith({ kind: 'people-entity', id: 'nova' })

    await act(async () => {
      await clusterActions?.adoptAgent({ name: '夏季新番研究员', roleTitle: '专项工作智能体' } as ClusterAgentItem)
    })
    expect(actWorkspace).toHaveBeenCalledWith(
      'createAgent',
      expect.objectContaining({
        name: '夏季新番研究员',
        perms: {
          '@moonweaveai/orsus-tool-fs': 'read',
          '@moonweaveai/orsus-tool-web': 'read',
        },
      }),
    )
    expect(openPeek).toHaveBeenCalledWith({ kind: 'people-entity', id: 'res-adopted-1' })

    await fiber.dispose()
    expect(ctx.slots.entries('main').some(entry => entry.options.key === SWARM_PANEL_ID)).toBe(false)
    expect(ctx.slots.entries('conversation.input.left').some(entry => entry.options.id === 'agent-team-swarm')).toBe(false)
  })

  it('resets observatoryUi and observatoryScope on Space switch and prefers spaceScope.defaultWorkspaceId', async () => {
    const ctx = new Context()
    const selectPanel = vi.fn()
    const createSession = vi.fn().mockResolvedValue('sess-personal-new')
    const openSession = vi.fn()
    const spaceMembers = createSnapshotStore<{ spaceId: string | null }>({ spaceId: 'space-test' })
    const spaceAccess = createSnapshotStore({ signal: undefined, revision: 1 })
    const workspaceSpaceScope = createSnapshotStore<WorkspaceSpaceScope>({
      activeSpaceId: 'space-test',
      primarySpaceId: 'space-test',
      allowedWorkspaceIds: new Set(['ws-test' as WorkspaceId]),
      foreignWorkspaceIds: new Set(['ws-personal' as WorkspaceId]),
      boundSessionIds: new Set([LEAD]),
      foreignSessionIds: new Set(),
      defaultWorkspaceId: 'ws-test' as WorkspaceId,
    })
    const workspacesList = createSnapshotStore({
      items: [
        { workspaceId: 'ws-test', path: '/home/.dsh/workspaces/test', sessionIds: [LEAD] },
        { workspaceId: 'ws-personal', path: '/home/.dsh/workspaces/personal', sessionIds: [] },
      ],
    })
    const sessionsList = createSnapshotStore<SessionListState>({
      ids: [LEAD],
      byId: { [LEAD]: { id: LEAD, displayTitle: 'Test Lead', updatedAt: 10, running: false, blank: false, retainedBy: { mainView: 1 } } },
      phase: 'ready',
      projectionsBySession: {},
    })

    ctx.provide('layout' as never, { selectPanel } as never)
    ctx.provide('sessions', {
      list: sessionsList, binding: () => undefined,
      forWork: async (request: { readonly ref: string; readonly workspaceId?: string }) => {
        expect(request.ref).toMatch(/^mission:space-personal:/)
        return { sessionId: await createSession({ workspaceId: request.workspaceId }) as SessionId }
      },
    } as never)
    ctx.provide('workspaces' as never, { list: workspacesList } as never)
    ctx.provide('uiSpaceMembers' as never, spaceMembers as never)
    ctx.provide('uiSpaceMemberAccess' as never, spaceAccess as never)
    ctx.provide('uiWorkspace', { openSession, spaceScope: workspaceSpaceScope } as never)
    ctx.provide('remote', { $mount: async () => async () => undefined } as never)
    ctx.provide('locale', new LocaleRuntime(ctx))
    await ctx.plugin(SlotRegistry).await()
    ctx.slots.register({
      name: 'root',
      children: {
        main: { kind: 'keyed', scope: 'root' },
        'sidebar.panellist': { kind: 'list', scope: 'root' },
        'conversation.session.header.actions': { kind: 'list', scope: 'session' },
        'conversation.input.left': { kind: 'list', scope: 'session' },
      },
    } as never, () => null)

    const fiber = ctx.plugin({ inject: [...inject], apply })
    await fiber.await()

    const pageEntry = ctx.slots.entries('main').find(entry => entry.options.key === SWARM_PANEL_ID)
    expect(pageEntry).toBeDefined()
    const injected = (pageEntry?.inject as never as () => SwarmPageInjected)()

    // Pin a run and scope in Space A (Test).
    injected.setSelectedRunId?.(LEAD)
    injected.setScope?.({ kind: 'session', sessionId: LEAD })

    expect(injected.hooks?.ui?.getSnapshot()).toEqual({
      selectedRunId: LEAD,
    })
    expect(injected.hooks?.scope?.getSnapshot()).toEqual({ kind: 'session', sessionId: LEAD })

    // Switch Space A (Test) -> Space B (Personal).
    workspaceSpaceScope.set({
      activeSpaceId: 'space-personal',
      primarySpaceId: 'space-test',
      allowedWorkspaceIds: new Set(['ws-personal' as WorkspaceId]),
      foreignWorkspaceIds: new Set(['ws-test' as WorkspaceId]),
      boundSessionIds: new Set(),
      foreignSessionIds: new Set([LEAD]),
      defaultWorkspaceId: 'ws-personal' as WorkspaceId,
    })
    spaceMembers.set({ spaceId: 'space-personal' })

    expect(injected.hooks?.ui?.getSnapshot()).toEqual({
      selectedRunId: null,
    })
    expect(injected.hooks?.scope?.getSnapshot()).toEqual({ kind: 'org' })

    // U10: Registered monitor slot exposes zero session/approval/fleet mutation methods.
    expect(Object.isFrozen(injected)).toBe(true)
    expect('createSwarmSession' in injected).toBe(false)
    expect('decideApproval' in injected).toBe(false)
    expect(injected.harnessFleetActions).toBeDefined()
    expect(Object.isFrozen(injected.harnessFleetActions)).toBe(true)
    expect(Object.keys(injected.harnessFleetActions ?? {}).sort()).toEqual(['loadRunDiff', 'refresh'])
    for (const forbidden of [
      'dispatchRun', 'fanOutRuns', 'steerRun', 'pauseRun', 'resumeRun', 'cancelRun',
      'probeHarnesses', 'registerCustomHarness', 'removeCustomHarness',
      'acceptFanOutWinner', 'acceptRunWorktree', 'discardRunWorktree', 'resolveFleetApproval',
    ]) {
      expect(forbidden in (injected.harnessFleetActions ?? {}), forbidden).toBe(false)
    }

    // Legitimate non-monitor launcher event in Personal prefers spaceScope.defaultWorkspaceId ('ws-personal') over items[0] ('ws-test').
    window.dispatchEvent(new CustomEvent(LAUNCH_ORG_SWARM_EVENT, { detail: { mode: 'session' } }))
    await vi.waitFor(() => {
      expect(createSession).toHaveBeenCalledWith({ workspaceId: 'ws-personal' })
    })

    await fiber.dispose()
  })
})
