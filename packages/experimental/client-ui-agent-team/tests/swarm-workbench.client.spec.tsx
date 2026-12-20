// @vitest-environment jsdom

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
import { en, zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@moonweaveai/orsus-client-locale/src/locales/zh.ts'
import {
  buildSwarmPromptDirective,
  createSwarmModeRegistry,
  EMPTY_ORG_SNAPSHOT,
  LAUNCH_ORG_SWARM_EVENT,
  requestSwarmWaveFocus,
  swarmWaveFocusStore,
  type OrgSnapshot,
  type SwarmSpaceScope,
} from '../src/client/org-swarm-store.ts'
import type { WorkspaceId } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { WorkspaceSpaceScope } from '@moonweaveai/orsus-client-ui-workspace/client'
import {
  ALL_SWARM_VIEW_IDS,
  buildPreviewSwarmModel,
  deriveSwarmViewModel,
  deriveUnifiedSwarmModel,
  SWARM_VIEW_GROUPS,
} from '../src/client/swarm-data.ts'
import {
  formatHumanDuration,
  formatWallClockTime,
  packLaneSpans,
} from '../src/client/views/LiveFlowViews.tsx'
import { SwarmComposerChip } from '../src/client/SwarmComposerChip.tsx'
import {
  SWARM_ADOPT_AGENT_EVENT,
  SWARM_CONFIGURE_AGENT_EVENT,
  SwarmWorkbench,
} from '../src/client/SwarmWorkbench.tsx'
import { SwarmPage, type SwarmPageProps } from '../src/client/SwarmPage.tsx'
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

describe('15-View Affect-UI Swarm Workbench', () => {
  const t = makeTranslate(en, commonEn)

  it('exposes exactly 15 categorized views and renders every single view cleanly on unified Org + Swarm snapshots', () => {
    expect(ALL_SWARM_VIEW_IDS).toHaveLength(15)
    expect(SWARM_VIEW_GROUPS.map(group => group.views.length)).toEqual([5, 5, 5])

    const model = deriveSwarmViewModel(
      realSwarmProjection,
      new Map([[LEAD, true], [API, true], [UI, false]]),
      new Map([[LEAD, 'claude-sonnet-4'], [API, 'gemini-2.5-pro']]),
      false,
      sampleOrg,
    )
    expect(model.conflictCount).toBe(1)
    expect(model.owners[0]?.name).toBe('Orsus Demo')
    expect(model.agents[0]?.displayName).toBe('Nova')

    for (const viewId of ALL_SWARM_VIEW_IDS) {
      const rendered = render(<SwarmWorkbench model={model} t={t} initialView={viewId} />)
      const viewRoot = rendered.container.querySelector(`[data-swarm-view="${viewId}"]`)
      expect(viewRoot, `view "${viewId}" should mount cleanly`).not.toBeNull()
      rendered.unmount()
    }
  })

  it('populates simulated wave preview exclusively with real workspace Org members (zero fake strangers)', () => {
    const preview = buildPreviewSwarmModel(t, sampleOrg)
    const names = preview.agents.map(a => a.displayName)
    expect(names).toContain('Nova')
    expect(names).toContain('Atlas')
    expect(names.join(' ')).not.toMatch(/api-architect|ui-builder|qa-verifier/u)
  })

  it('supports interactive category switching, view pills, and Memory Graph search filtering', () => {
    const model = deriveSwarmViewModel(realSwarmProjection, new Map(), new Map(), false, sampleOrg)
    render(<SwarmWorkbench model={model} t={t} initialView="lanes" />)

    expect(document.querySelector('[data-swarm-view="lanes"]')).not.toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: en['group.contextControl'] }))
    expect(document.querySelector('[data-swarm-view="handoff"]')).not.toBeNull()
    expect(screen.getAllByText(/86% saved/u).length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: en['view.memory'] }))
    expect(document.querySelector('[data-swarm-view="memory"]')).not.toBeNull()
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'hmac' } })
    expect(screen.getByText('Stateless HMAC removes lock contention.')).toBeTruthy()
    expect(screen.queryByText('packages/shared/types.ts is touched by both workers.')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['view.overlap'] }))
    expect(screen.getByText(/1 concurrent write-scope overlap/u)).toBeTruthy()
  })

  it('resolves lead identity from workSessions, clamps legacy long span labels, and hides Open session on unspawned Org agents', () => {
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

    const onOpenAgent = vi.fn()
    const rendered = render(<SwarmWorkbench model={model} t={t} initialView="crew" onOpenAgent={onOpenAgent} />)
    // Lead has a real sessionId so it renders 1 Open session button; unspawned Atlas omits the dead button.
    expect(screen.getAllByRole('button', { name: en.open })).toHaveLength(1)
    rendered.unmount()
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
    render(<SwarmWorkbench model={model} t={t} initialView="handoff" />)
    expect(screen.getByText('test role → 夏季新番研究员')).toBeTruthy()
    expect(screen.getByText('是否需要单独统计流媒体独占番剧？')).toBeTruthy()
    const expandBtn = screen.getByRole('button', { name: en['task.expand'] })
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(expandBtn)
    expect(screen.getByRole('button', { name: en['task.collapse'] }).getAttribute('aria-expanded')).toBe('true')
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

  it('self-heals completed historical swarm spans/waves, clamps endMs, derives done machineState, and renders elapsed Lanes ruler without now line', () => {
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
    expect(model.spans.every(span => span.endMs !== undefined && span.endMs <= 22_000)).toBe(true)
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
    const packed = packLaneSpans(
      model.spans.filter(s => s.agentId === API),
      model.timelineStartMs,
      model.timelineEndMs - model.timelineStartMs,
      false,
    )
    expect(packed.trackCount).toBe(2)
    expect(packed.items.map(item => item.rowTrack).sort()).toEqual([0, 1])

    // AgentLanesView: real wall-clock ruler (never abstract +00:12), historical clock badge, no now line, multi-row track height.
    const lanes = render(<SwarmWorkbench model={model} t={t} initialView="lanes" />)
    const lanesRoot = lanes.container.querySelector('[data-swarm-view="lanes"]')
    expect(lanesRoot?.getAttribute('data-lanes-live')).toBe('false')
    expect(lanes.container.querySelector('[data-lane-now-line]')).toBeNull()
    const rulerText = lanes.container.querySelector('[data-lanes-ruler]')?.textContent ?? ''
    expect(rulerText).toMatch(/\d{2}:\d{2}:\d{2}/u)
    expect(rulerText).not.toContain('+00:12')
    expect(rulerText).not.toContain('00:00')
    expect(lanes.container.querySelector('[data-lanes-clock-badge]')?.textContent).toMatch(/Ended .+ · Now \d{2}:\d{2}:\d{2}/u)
    const workerTrack = lanes.container.querySelector('[data-lane-tracks="2"]') as HTMLElement | null
    expect(workerTrack).not.toBeNull()
    expect(workerTrack?.style.minHeight).toBe('94px')
    const blocks = [...lanes.container.querySelectorAll('[data-lane-block]')] as HTMLElement[]
    for (const block of blocks) {
      expect(block.getAttribute('data-span-status')).not.toBe('running')
      expect(block.style.width).not.toBe('99%')
    }
    lanes.unmount()

    // AgentLoopView: actual 0 loop-backs and no loop-back SVG arc when none occurred.
    const loop = render(<SwarmWorkbench model={model} t={t} initialView="loop" />)
    const loopRoot = loop.container.querySelector('[data-swarm-view="loop"]')
    expect(loopRoot?.getAttribute('data-loop-backs')).toBe('0')
    expect(loop.container.querySelector('[data-loop-arc]')).toBeNull()
    expect(loop.container.textContent).toContain('0×')
    loop.unmount()

    // AgentLoopView: real backward transition (verifying -> executing) shows 1× and renders loop-back arc.
    const loopWithBack = render(
      <SwarmWorkbench
        model={{
          ...model,
          stateTransitions: [
            ...model.stateTransitions,
            { agentName: 'summer', from: 'verifying', to: 'executing', timestamp: 19_000, reason: 'Retry' },
          ],
        }}
        t={t}
        initialView="loop"
      />,
    )
    expect(loopWithBack.container.querySelector('[data-swarm-view="loop"]')?.getAttribute('data-loop-backs')).toBe('1')
    expect(loopWithBack.container.querySelector('[data-loop-arc]')).not.toBeNull()
    expect(loopWithBack.container.textContent).toContain('1×')
    loopWithBack.unmount()

    // AgentQueueView: marks in_progress tasks as completed when activeRuns === 0.
    const queue = render(<SwarmWorkbench model={model} t={t} initialView="queue" />)
    const runningCol = queue.container.querySelector('[data-queue-column="running"]')
    const completedCol = queue.container.querySelector('[data-queue-column="completed"]')
    expect(runningCol?.textContent).toContain(en['queue.emptyColumn'])
    expect(completedCol?.textContent).toContain('2026 夏番·秋番')
    queue.unmount()
  })

  it('wires inline Approve/Deny in AgentLanesView, uses fleet.activeOnly in AgentFleetView, derives real Queue progress, and connects only true owners in AgentOverlapMapView', async () => {
    const liveModel = deriveUnifiedSwarmModel({
      team: realSwarmProjection,
      org: sampleOrg,
      liveRunning: new Map([[LEAD, true], [API, true], [UI, false]]),
      activeRunCount: 1,
      t,
    })

    // 1. AgentLanesView inline Approve/Deny invokes onDecideApproval callback.
    const onDecideApproval = vi.fn().mockResolvedValue(undefined)
    const lanes = render(
      <SwarmWorkbench model={liveModel} t={t} initialView="lanes" onDecideApproval={onDecideApproval} />,
    )
    expect(lanes.container.querySelector('[data-lane-now-line]')).not.toBeNull()
    const approveBtn = screen.getByRole('button', { name: en['lanes.approve'] })
    await act(async () => {
      fireEvent.click(approveBtn)
      await Promise.resolve()
    })
    expect(onDecideApproval).toHaveBeenCalledWith('inbox-1', 'approved')
    lanes.unmount()

    // 2. AgentFleetView uses localized fleet.activeOnly instead of mislabeled pauseAll.
    const fleet = render(<SwarmWorkbench model={liveModel} t={t} initialView="fleet" />)
    const toggle = screen.getByRole('button', { name: en['fleet.activeOnly'] })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: en['fleet.showAll'] }).getAttribute('aria-pressed')).toBe('true')
    fleet.unmount()

    // 3. AgentQueueView derives real progress instead of hardcoded 64%.
    const queue = render(<SwarmWorkbench model={liveModel} t={t} initialView="queue" />)
    const progressEl = queue.container.querySelector('[data-task-progress]') as HTMLElement | null
    expect(progressEl).not.toBeNull()
    // task-1 belongs to atlas (2100 + 1100 = 3200 tok) with handoff budget 3500 -> 91% (not 64%).
    expect(progressEl?.getAttribute('data-task-progress')).toBe('91')
    expect(progressEl?.style.width).toBe('91%')
    queue.unmount()

    // 4. AgentOverlapMapView connects each scope strictly to its true owners only (zero modulo fallback).
    const rectSpy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.hasAttribute('data-overlap-left')) {
        return { left: 10, right: 120, top: 20, bottom: 52, width: 110, height: 32, x: 10, y: 20, toJSON: () => ({}) }
      }
      if (this.hasAttribute('data-overlap-scope')) {
        return { left: 200, right: 420, top: 20, bottom: 72, width: 220, height: 52, x: 200, y: 20, toJSON: () => ({}) }
      }
      if (this.hasAttribute('data-overlap-right')) {
        return { left: 500, right: 620, top: 20, bottom: 52, width: 120, height: 32, x: 500, y: 20, toJSON: () => ({}) }
      }
      return { left: 0, right: 640, top: 0, bottom: 300, width: 640, height: 300, x: 0, y: 0, toJSON: () => ({}) }
    })
    const overlap = render(<SwarmWorkbench model={liveModel} t={t} initialView="overlap" />)
    const coverageEdges = [...overlap.container.querySelectorAll('path[data-edge-scope="artifacts/coverage"]')]
    // artifacts/coverage is owned ONLY by lead (Nova, id=LEAD) — must NOT connect to uninvolved right agent Verifier (UI)!
    expect(coverageEdges.length).toBe(1)
    expect(coverageEdges[0]?.getAttribute('data-edge-owner')).toBe(LEAD)
    expect(coverageEdges.some(edge => edge.getAttribute('data-edge-owner') === UI)).toBe(false)
    const coverageCard = overlap.container.querySelector('[data-overlap-scope="artifacts/coverage"]')
    expect(coverageCard?.getAttribute('data-overlap-ownership')).toBe('single')
    const sharedCard = overlap.container.querySelector('[data-overlap-scope="packages/shared/types.ts"]')
    expect(sharedCard?.getAttribute('data-overlap-ownership')).toBe('shared')
    rectSpy.mockRestore()
    overlap.unmount()
  })

  it('bounds missing-endMs legacy worker spans realistically instead of clamping to a 174530ms session end, formats human durations, aligns wall-clock ruler, and renders Org governance controls', async () => {
    const tZh = makeTranslate(zh, commonZh)

    // 1. Human-readable duration formatter in both zh and en (never bare +02:55 or raw 174530 ms).
    expect(formatHumanDuration(850, tZh)).toBe('850 毫秒')
    expect(formatHumanDuration(850, t)).toBe('850ms')
    expect(formatHumanDuration(4_200, tZh)).toBe('4.2 秒')
    expect(formatHumanDuration(4_200, t)).toBe('4.2s')
    expect(formatHumanDuration(174_530, tZh)).toBe('2 分 55 秒')
    expect(formatHumanDuration(174_530, t)).toBe('2m 55s')
    expect(formatHumanDuration(3_900_000, tZh)).toBe('1 小时 05 分')
    expect(formatHumanDuration(3_900_000, t)).toBe('1h 05m')

    // 2. Legacy worker missing endMs with 106 -> 0 tok inside a 174,530 ms completed session.
    const now = Date.now()
    const recentStart = now - 180_000
    const recentEnd = recentStart + 174_530
    const fig6Team: TeamProjection = {
      members: [
        { id: LEAD, name: 'lead', role: 'lead', phase: 'active', residentId: 'nova', displayName: 'Nova' },
        {
          id: API,
          name: 'summer-researcher',
          role: 'teammate',
          phase: 'active',
          displayName: '夏季新番研究员',
          description: '夏季新番研究员：调研 2026 夏季新番',
        },
      ],
      tasks: [],
      spans: [
        {
          id: 'sp-lead-long' as TeamSpanId,
          agentId: LEAD,
          agentName: 'lead',
          kind: 'orchestrator',
          label: '主控编排',
          startMs: recentStart,
          endMs: recentEnd,
          durationMs: 174_530,
          tokenIn: 1_200,
          tokenOut: 400,
          status: 'ok',
          depth: 0,
        },
        {
          id: 'sp-summer-legacy' as TeamSpanId,
          parentSpanId: 'sp-lead-long' as TeamSpanId,
          agentId: API,
          agentName: '夏季新番研究员',
          kind: 'worker',
          label: '调研夏季新番',
          startMs: recentStart + 2_000,
          tokenIn: 106,
          tokenOut: 0,
          status: 'running',
          depth: 1,
        },
      ],
    }

    const recentModel = deriveUnifiedSwarmModel({
      team: fig6Team,
      org: { ...sampleOrg, people: sampleOrg.people.filter(p => p.id === 'nova') },
      liveRunning: new Map([[LEAD, false], [API, false]]),
      activeRunCount: 0,
      t: tZh,
    })

    const summerSpan = recentModel.spans.find(sp => sp.id === 'sp-summer-legacy')
    expect(summerSpan?.status).toBe('ok')
    expect(summerSpan?.estimatedEnd).toBe(true)
    // Token-proportional bound: 106 * 18 = 1908ms — NEVER stretched to 174,530ms!
    expect(summerSpan?.durationMs).toBe(1908)
    expect(summerSpan?.endMs).toBe(recentStart + 2_000 + 1908)

    // 3. Recently completed session (< 10 min ago) aligns right edge to real current time (`现在 HH:mm:ss`) + now line,
    //    shows unambiguous Chinese duration (`2 分 55 秒`), and shows `权限与配置` vs `专项临时` + `纳管并配权`.
    const onConfigureAgent = vi.fn()
    const onAdoptAgent = vi.fn().mockResolvedValue(undefined)
    const rendered = render(
      <SwarmWorkbench
        model={recentModel}
        t={tZh}
        initialView="lanes"
        onConfigureAgent={onConfigureAgent}
        onAdoptAgent={onAdoptAgent}
      />,
    )
    const lanesRoot = rendered.container.querySelector('[data-swarm-view="lanes"]')
    expect(lanesRoot?.getAttribute('data-lanes-aligned-now')).toBe('true')
    expect(rendered.container.querySelector('[data-lane-now-line]')).not.toBeNull()
    const rulerText = rendered.container.querySelector('[data-lanes-ruler]')?.textContent ?? ''
    expect(rulerText).toContain(formatWallClockTime(recentStart))
    expect(rulerText).toContain('现在 ')
    expect(rulerText).not.toContain('+02:55')
    expect(rendered.container.textContent).not.toContain('174530 ms')
    expect(rendered.container.querySelector('[data-lanes-duration]')?.textContent).toContain('2 分 55 秒')

    // Managed Org agent (Nova) renders `权限与配置`; legacy ephemeral specialist (`夏季新番研究员`) renders `专项临时` + `纳管并配权`.
    expect(rendered.container.querySelector('[data-agent-ephemeral="true"]')?.textContent).toBe('专项临时')
    const configureBtn = screen.getByRole('button', { name: '权限与配置' })
    const adoptBtn = screen.getByRole('button', { name: '纳管并配权' })
    fireEvent.click(configureBtn)
    expect(onConfigureAgent).toHaveBeenCalledWith(expect.objectContaining({ residentId: 'nova', displayName: 'Nova' }))
    await act(async () => {
      fireEvent.click(adoptBtn)
      await Promise.resolve()
    })
    expect(onAdoptAgent).toHaveBeenCalledWith(expect.objectContaining({ displayName: '夏季新番研究员' }))
    rendered.unmount()

    // 4. Older historical session (> 10 min ago) uses real HH:mm:ss ticks + `结束于 ... · 当前 ...` badge without squashing bars.
    const oldStart = now - 3 * 3_600_000
    const oldEnd = oldStart + 174_530
    const oldModel = deriveUnifiedSwarmModel({
      team: {
        ...fig6Team,
        spans: [
          { ...fig6Team.spans![0]!, startMs: oldStart, endMs: oldEnd, durationMs: 174_530 },
          { ...fig6Team.spans![1]!, startMs: oldStart + 2_000 },
        ],
      },
      org: { ...sampleOrg, people: sampleOrg.people.filter(p => p.id === 'nova') },
      liveRunning: new Map([[LEAD, false], [API, false]]),
      activeRunCount: 0,
      t: tZh,
    })
    const oldRendered = render(<SwarmWorkbench model={oldModel} t={tZh} initialView="lanes" />)
    expect(oldRendered.container.querySelector('[data-swarm-view="lanes"]')?.getAttribute('data-lanes-aligned-now')).toBe('false')
    expect(oldRendered.container.querySelector('[data-lane-now-line]')).toBeNull()
    expect(oldRendered.container.querySelector('[data-lanes-clock-badge]')?.textContent).toMatch(/^结束于 .+ · 当前 \d{2}:\d{2}:\d{2}$/u)
    oldRendered.unmount()
  })
})

describe('SwarmComposerChip inside conversation.input.left', () => {
  const t = makeTranslate(en, commonEn)

  it('toggles Swarm mode, lists real Org Resident agents, and opens split view', () => {
    const modes = createSwarmModeRegistry()
    const orgStore = createSnapshotStore<OrgSnapshot>(sampleOrg)
    const openSplitPane = vi.fn()
    const openOrgPage = vi.fn()

    render(
      <SwarmComposerChip
        sessionId={LEAD}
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

    fireEvent.click(screen.getByRole('button', { name: en['composer.openSplit'] }))
    expect(openSplitPane).toHaveBeenCalledOnce()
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
    return { props, openOrgPage, openSession }
  }

  it('shows live unified Org entities as a strictly read-only monitor (U10) with atomic snapshot counts', async () => {
    const { props, openOrgPage } = makePageProps({})
    const { container } = render(<SwarmPage {...props} />)

    expect(container.querySelector('[data-readonly-monitor="true"]')).not.toBeNull()
    expect(screen.getByText(/3 members · 1 teams · 2 agents · 0 active runs/u)).toBeTruthy()
    expect(screen.getByText('Orsus Demo')).toBeTruthy()
    expect(screen.getByText('Nova')).toBeTruthy()
    expect(screen.getByText('Atlas')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['page.manageOrg'], 'u') }))
    expect(openOrgPage).toHaveBeenCalledOnce()

    // U10: No session launch, adoption, config, or approval mutation controls inside the Agent Cluster monitor.
    expect(screen.queryByRole('button', { name: new RegExp(en['page.newSwarmSession'], 'u') })).toBeNull()
    expect('createSwarmSession' in props).toBe(false)
    expect('decideApproval' in props).toBe(false)
    for (const selector of [
      '[data-agent-action="configure"]',
      '[data-agent-action="adopt"]',
      '[data-human-gate-confirm]',
      '[data-harness-launcher]',
      '[data-harness-engine-config]',
      '[data-engine-config-drawer]',
      '[data-run-accept-worktree]',
      '[data-run-discard-worktree]',
      '[data-run-cancel]',
      '[data-steer-input]',
      '[data-approval-allow]',
      '[data-approval-deny]',
    ]) {
      expect(container.querySelector(selector), selector).toBeNull()
    }

    // Switching to Harness Fleet tab stays strictly read-only too (no launcher or engine-config controls) and omits duplicate inner tab.
    expect(container.querySelector('[data-swarm-tab="harness-fleet"]')).toBeNull()
    fireEvent.click(container.querySelector('[data-page-tab="harness-fleet"]') as Element)
    expect(container.querySelector('[data-swarm-view="harness-fleet"]')).not.toBeNull()
    expect(container.querySelector('[data-harness-launcher]')).toBeNull()
    expect(container.querySelector('[data-harness-engine-config]')).toBeNull()
    expect(container.querySelector('[data-engine-config-drawer]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['page.previewToggle'] }))
    const workbench = document.querySelector('[data-swarm-workbench]')
    expect(workbench?.getAttribute('data-preview')).toBe('true')
    expect(screen.getAllByRole('status').some(node => node.textContent?.includes(en['page.previewBanner']))).toBe(true)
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
    expect(screen.getByText(/1 active runs/u)).toBeTruthy()
    expect(screen.getAllByText('Refactor auth').length).toBeGreaterThan(0)
    expect(screen.queryByText('Idle team')).toBeNull()
    expect(screen.queryByText('No team')).toBeNull()
  })

  it('registers composer chip, header drawer, sidebar destination, and handles dsh:launch-org-swarm events', async () => {
    const ctx = new Context()
    const selectPanel = vi.fn()
    const openSession = vi.fn()
    ctx.provide('layout' as never, { selectPanel } as never)
    ctx.provide('sessions', {
      binding: () => undefined,
      create: vi.fn().mockResolvedValue(LEAD),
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

    // Verify inline governance event bridge (`权限与配置` -> Org sidePeek, `纳管并配权` -> createAgent + Org sidePeek).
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

    await act(async () => {
      window.dispatchEvent(new CustomEvent(SWARM_CONFIGURE_AGENT_EVENT, {
        detail: { residentId: 'nova' },
      }))
    })
    expect(selectPanel).toHaveBeenCalledWith('org-chart')
    expect(openPeek).toHaveBeenCalledWith({ kind: 'people-entity', id: 'nova' })

    await act(async () => {
      let done!: () => void
      const settled = new Promise<void>((resolve) => { done = resolve })
      window.dispatchEvent(new CustomEvent(SWARM_ADOPT_AGENT_EVENT, {
        detail: {
          name: '夏季新番研究员',
          roleTitle: '专项工作智能体',
          prompt: '调研 2026 夏季新番',
          leadResidentId: 'nova',
          claim: () => ({ resolve: done, reject: () => { done() } }),
        },
      }))
      await settled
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

  it('registers the Swarm breadcrumb trail and refreshes it when the locale changes', async () => {
    const ctx = new Context()
    const withdraw = vi.fn()
    const register = vi.fn((_panel: string, _source: { getSnapshot(): readonly { label: string }[] }) => withdraw)
    ctx.provide('layout' as never, { selectPanel: vi.fn() } as never)
    ctx.provide('sessions', { binding: () => undefined, create: vi.fn() })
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
        [LEAD]: summary(LEAD, 'Test Space Swarm', 200, '/home/.dsh/workspaces/test'),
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
      allowedWorkspacePaths: ['/home/.dsh/workspaces/test'],
      foreignWorkspacePaths: ['/home/.dsh/workspaces/personal'],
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
    expect(screen.getAllByText('Test Space Swarm').length).toBeGreaterThan(0)
    expect(screen.getByText(/1 active runs/u)).toBeTruthy()

    // Switch to clean Personal Space: 0 agents, 0 workSessions, empty workspace.
    act(() => {
      orgStore.set({ ...EMPTY_ORG_SNAPSHOT, connected: true })
      spaceScopeStore.set({
        activeSpaceId: 'space-personal',
        boundSessionIds: new Set(),
        foreignSessionIds: new Set([LEAD]),
        allowedWorkspacePaths: ['/home/.dsh/workspaces/personal'],
        foreignWorkspacePaths: ['/home/.dsh/workspaces/test'],
      })
    })

    expect(screen.queryByText('Test Space Swarm')).toBeNull()
    expect(screen.getByText(/0 members · 0 teams · 0 agents · 0 active runs/u)).toBeTruthy()
    expect(screen.getByText(en['page.noRuns'])).toBeTruthy()
  })

  it('resets observatoryUi, observatoryScope, and swarmWaveFocusStore on Space switch and prefers spaceScope.defaultWorkspaceId', async () => {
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
    ctx.provide('sessions', { list: sessionsList, binding: () => undefined, create: createSession } as never)
    ctx.provide('workspaces' as never, { list: workspacesList } as never)
    ctx.provide('uiSpaceMembers' as never, spaceMembers as never)
    ctx.provide('uiSpaceMemberAccess' as never, spaceAccess as never)
    ctx.provide('uiWorkspace', { openSession, spaceScope: workspaceSpaceScope } as never)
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
    const injected = (pageEntry?.inject as never as () => import('../src/client/SwarmPage.tsx').SwarmPageInjected)()

    // Pin a run, view, entry, scope, and wave focus in Space A (Test).
    injected.setActiveView?.('lanes')
    injected.setActiveEntryId?.('entry-test-1')
    injected.setSelectedRunId?.(LEAD)
    injected.setScope?.({ kind: 'session', sessionId: LEAD })
    requestSwarmWaveFocus({ waveId: 'wave-test-1' })

    expect(injected.hooks?.ui?.getSnapshot()).toEqual({
      activeView: 'lanes',
      activeEntryId: 'entry-test-1',
      selectedRunId: LEAD,
    })
    expect(injected.hooks?.scope?.getSnapshot()).toEqual({ kind: 'session', sessionId: LEAD })
    expect(swarmWaveFocusStore.getSnapshot()?.waveId).toBe('wave-test-1')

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
      activeView: 'org',
      activeEntryId: null,
      selectedRunId: null,
    })
    expect(injected.hooks?.scope?.getSnapshot()).toEqual({ kind: 'org' })
    expect(swarmWaveFocusStore.getSnapshot()).toBeNull()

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
