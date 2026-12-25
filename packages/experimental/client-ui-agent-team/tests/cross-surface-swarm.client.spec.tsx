// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TeamProjection, TeamSpanId } from '@moonweaveai/orsus-experimental-agent-team/client'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import {
  createOrgSnapshotStore,
  createSwarmSpaceScopeStore,
  sameOrgSnapshot,
  type OrgSnapshot,
} from '../src/client/org-swarm-store.ts'
import {
  deriveUnifiedSwarmModel,
  synthesizeCrossSurfaceSwarmData,
} from '../src/client/swarm-data.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const LEAD = 'lead-cross-sess' as SessionId
const WORKER = 'worker-cross-sess' as SessionId

function makeCrossSurfaceOrg(now: number): OrgSnapshot {
  return {
    connected: true,
    people: [
      { id: 'owner-demo', kind: 'human', name: '林晨', status: 'active', title: '产品负责人' },
      {
        id: 'nova',
        kind: 'agent',
        name: 'Nova',
        status: 'active',
        roleId: 'role-lead',
        model: 'claude-sonnet-4',
        state: 'working',
        perms: { '@moonweaveai/orsus-tool-fs': 'write' },
      },
      {
        id: 'atlas',
        kind: 'agent',
        name: 'Atlas',
        status: 'active',
        roleId: 'role-ui',
        model: 'gemini-2.5-pro',
        state: 'working',
        perms: { '@moonweaveai/orsus-tool-web': 'read' },
      },
    ],
    teams: [
      { id: 'team-core', name: 'Core Platform', purpose: 'Core delivery', owner: 'owner-demo' },
    ],
    roles: [
      { id: 'role-lead', name: 'Lead Engineer', team: 'team-core', desc: 'Orchestrate release', holder: 'nova' },
      { id: 'role-ui', name: 'UI Architect', team: 'team-core', desc: 'Design UI', holder: 'atlas' },
    ],
    workSessions: [],
    groups: [
      {
        id: 'grp-release',
        name: '发布作战群',
        kind: 'group',
        members: ['nova', 'owner-demo', 'temp-qa'],
        lead: 'nova',
        activeWave: {
          id: 'wave-release-7',
          label: 'v7 发布确认波次',
          status: 'input-required',
          startedAt: now - 40_000,
          steps: [
            {
              id: 'step-check',
              actorId: 'nova',
              actorKind: 'agent',
              label: '执行发布前回归检查',
              status: 'ok',
              startMs: now - 40_000,
              endMs: now - 20_000,
              durationMs: 20_000,
            },
            {
              id: 'step-temp-qa',
              actorId: 'temp-qa',
              actorName: '临时验收专员',
              actorKind: 'agent',
              label: '抽检移动端截图',
              status: 'ok',
              startMs: now - 30_000,
              endMs: now - 18_000,
              durationMs: 12_000,
            },
            {
              id: 'step-human-signoff',
              actorId: 'owner-demo',
              actorKind: 'human',
              label: '生产发布最终确认',
              status: 'input-required',
              startMs: now - 18_000,
              humanPrompt: '请确认是否立即发布 v7.0 至生产环境？',
            },
          ],
        },
        handoffs: [
          {
            id: 'grp-ho-1',
            from: 'nova',
            to: 'owner-demo',
            objective: '交接回归结果并请求发布确认',
            timestamp: now - 19_000,
          },
        ],
      },
      {
        id: 'grp-triage',
        name: '故障分诊群',
        kind: 'group',
        members: ['atlas'],
        liveActivities: [
          {
            id: 'act-1',
            actorId: 'atlas',
            label: '分析告警日志',
            status: 'running',
            startedAt: now - 10_000,
          },
        ],
      },
    ],
    runs: [
      {
        id: 'run-task-42',
        title: '修复会话重连抖动',
        agent: 'atlas',
        status: 'running',
        task: 'CAN-42',
        project: 'proj-core',
        startedAt: now - 25_000,
      },
      {
        id: 'run-goal-q4',
        title: '推进 Q4 稳定性目标复盘',
        agent: 'nova',
        status: 'done',
        project: 'proj-reliability',
        startedAt: now - 90_000,
        endedAt: now - 60_000,
      },
    ],
    goals: [
      {
        id: 'goal-reliability',
        title: '核心链路 99.95% 可用性',
        owner: 'owner-demo',
        status: 'active',
        projects: ['proj-reliability'],
      },
    ],
  }
}

function makeSampleSessionTeam(now: number): TeamProjection {
  return {
    members: [
      { id: LEAD, name: 'lead', role: 'lead', phase: 'active', residentId: 'nova', displayName: 'Nova' },
      { id: WORKER, name: 'atlas', role: 'teammate', phase: 'active', residentId: 'atlas', displayName: 'Atlas' },
    ],
    tasks: [],
    spans: [
      {
        id: 'sess-span-1' as TeamSpanId,
        agentId: LEAD,
        agentName: 'lead',
        kind: 'orchestrator',
        label: '规划跨面观测方案',
        startMs: now - 35_000,
        endMs: now - 15_000,
        durationMs: 20_000,
        tokenIn: 500,
        tokenOut: 200,
        status: 'ok',
        depth: 0,
      },
    ],
  }
}

describe('Cross-surface Swarm Observatory (org-swarm-store + swarm-data)', () => {
  it('loads group, run, and goal kinds alongside Org kinds and tolerates missing host kinds', async () => {
    const ctx = new Context()
    const now = Date.now()
    const fixtureOrg = makeCrossSurfaceOrg(now)
    const loadCalls: string[] = []
    const wsMock = {
      getSnapshot: () => ({
        link: 'live',
        kinds: {
          person: { items: fixtureOrg.people },
          team: { items: fixtureOrg.teams },
          role: { items: fixtureOrg.roles },
          session: { items: [] },
          group: { items: fixtureOrg.groups },
          run: { items: fixtureOrg.runs },
          goal: { items: fixtureOrg.goals },
        },
      }),
      subscribe: () => () => undefined,
      load: (kind: string) => {
        loadCalls.push(kind)
        if (kind === 'goal' || kind === 'task' || kind === 'project') return Promise.reject(new Error(`${kind} kind unavailable on host`))
        return Promise.resolve()
      },
    }

    const store = createOrgSnapshotStore(ctx)
    ctx.provide('workspaceStore' as never, wsMock as never)
    await Promise.resolve()

    expect(loadCalls).toEqual(expect.arrayContaining(['person', 'team', 'role', 'session', 'group', 'run', 'goal']))
    const snap = store.getSnapshot()
    expect(snap.connected).toBe(true)
    expect(snap.groups).toHaveLength(2)
    expect(snap.runs).toHaveLength(2)
    expect(snap.goals).toHaveLength(1)
  })

  it('projects Messages group waves (with HumanActor input-required gates), Task/Goal runs, and Work Sessions', () => {
    const now = Date.now()
    const org = makeCrossSurfaceOrg(now)
    const entries = synthesizeCrossSurfaceSwarmData(org, [
      {
        sessionId: LEAD,
        title: '核心架构重构会话',
        team: makeSampleSessionTeam(now),
        running: false,
        updatedAt: now - 15_000,
      },
    ])

    const groupEntry = entries.find(entry => entry.sourceKind === 'group' && entry.sourceId === 'grp-release')
    expect(groupEntry).toBeDefined()
    expect(groupEntry?.sourceLabel).toBe('发布作战群')
    expect(groupEntry?.waveId).toBe('wave-release-7')
    expect(groupEntry?.hasHumanGate).toBe(true)
    expect(groupEntry?.running).toBe(true)

    const humanNode = groupEntry?.model.agents.find(agent => agent.actorKind === 'human')
    expect(humanNode).toMatchObject({
      displayName: '林晨',
      actorKind: 'human',
      machineState: 'waiting',
      waitingHumanGate: {
        waveId: 'wave-release-7',
        stepId: 'step-human-signoff',
        humanPrompt: '请确认是否立即发布 v7.0 至生产环境？',
      },
    })
    const gateSpan = groupEntry?.model.spans.find(span => span.stepStatus === 'input-required')
    expect(gateSpan?.waitingHumanGate?.waveId).toBe('wave-release-7')
    expect(gateSpan?.waitingHumanGate?.stepId).toBe('step-human-signoff')

    const liveActGroup = entries.find(entry => entry.sourceKind === 'group' && entry.sourceId === 'grp-triage')
    expect(liveActGroup?.model.spans).toHaveLength(1)

    const taskEntry = entries.find(entry => entry.sourceKind === 'task' && entry.sourceId === 'CAN-42')
    expect(taskEntry?.sourceLabel).toBe('修复会话重连抖动')
    expect(taskEntry?.running).toBe(true)

    const goalEntry = entries.find(entry => entry.sourceKind === 'goal' && entry.sourceId === 'goal-reliability')
    expect(goalEntry?.sourceLabel).toBe('推进 Q4 稳定性目标复盘')

    const sessionEntry = entries.find(entry => entry.sourceKind === 'session' && entry.sourceId === LEAD)
    expect(sessionEntry?.sourceLabel).toBe('核心架构重构会话')
  })

  it('splits workspace-comms GroupActiveWave steps using assigneeId/assigneeKind/assigneeName into separate agent and human lanes', () => {
    const now = Date.now()
    const org: OrgSnapshot = {
      connected: true,
      people: [
        { id: 'human-chika', kind: 'human', name: 'chikakomari', status: 'active' },
        { id: 'res-2', kind: 'agent', name: 'test role 2', status: 'active', model: 'openai/gpt-4o-mini' },
        { id: 'res-3', kind: 'agent', name: 'test role 3', status: 'active', model: 'openai/gpt-4o-mini' },
      ],
      teams: [],
      roles: [],
      workSessions: [],
      groups: [
        {
          id: 'grp-live',
          name: '测试交流群',
          kind: 'group',
          members: ['human-chika', 'res-2', 'res-3'],
          lead: 'res-2',
          activeWave: {
            waveId: 'wave-live-1',
            summary: 'Parallel status check',
            status: 'input-required',
            updatedAt: now,
            steps: [
              {
                stepId: 'step-1',
                title: 'test role 2 slice',
                assigneeKind: 'agent',
                assigneeId: 'res-2',
                assigneeName: 'test role 2',
                objective: 'Report progress',
                status: 'done',
              },
              {
                stepId: 'step-2',
                title: 'test role 3 slice',
                assigneeKind: 'agent',
                assigneeId: 'res-3',
                assigneeName: 'test role 3',
                objective: 'Report risks',
                status: 'done',
              },
              {
                stepId: 'step-3',
                title: 'Human confirmation: chikakomari',
                assigneeKind: 'human',
                assigneeId: 'human-chika',
                assigneeName: 'chikakomari',
                objective: 'Confirm wave continuation',
                humanPrompt: '请确认是否继续汇总',
                status: 'input-required',
              },
            ],
          },
        },
      ],
    }

    const entries = synthesizeCrossSurfaceSwarmData(org)
    const entry = entries.find(item => item.sourceKind === 'group' && item.sourceId === 'grp-live')
    expect(entry).toBeDefined()
    expect(entry?.model.agents).toHaveLength(3)
    expect(entry?.model.agents.map(a => `${a.actorKind}:${a.displayName}`)).toEqual([
      'agent:test role 2',
      'agent:test role 3',
      'human:chikakomari',
    ])
    const humanLane = entry?.model.agents.find(a => a.actorKind === 'human')
    expect(humanLane?.waitingHumanGate).toEqual({
      waveId: 'wave-live-1',
      stepId: 'step-3',
      humanPrompt: '请确认是否继续汇总',
    })
  })
})

describe('group wave actor status precedence', () => {
  it('lets a running status and a waiting gate outrank later step results, while live activities overwrite freely', () => {
    const org: OrgSnapshot = {
      connected: true,
      people: [],
      teams: [],
      roles: [],
      workSessions: [],
      groups: [{
        id: 'grp-priority',
        name: 'Priority group',
        kind: 'group',
        members: [],
        activeWave: {
          waveId: 'wave-priority',
          status: 'running',
          steps: [
            { stepId: 's-x1', assigneeId: 'x', assigneeName: 'X', assigneeKind: 'agent', status: 'running' },
            { stepId: 's-x2', assigneeId: 'x', assigneeName: 'X', assigneeKind: 'agent', status: 'error' },
            { stepId: 's-x3', assigneeId: 'x', assigneeName: 'X', assigneeKind: 'agent', status: 'ok' },
            { stepId: 's-y1', assigneeId: 'y', assigneeName: 'Y', assigneeKind: 'agent', status: 'error' },
            { stepId: 's-z1', assigneeId: 'z', assigneeName: 'Z', assigneeKind: 'agent', status: 'input-required', humanPrompt: 'Proceed?' },
            { stepId: 's-z2', assigneeId: 'z', assigneeName: 'Z', assigneeKind: 'agent', status: 'running' },
            { stepId: 's-z3', assigneeId: 'z', assigneeName: 'Z', assigneeKind: 'agent', status: 'error' },
            { stepId: 's-w1', assigneeId: 'w', assigneeName: 'W', assigneeKind: 'agent', status: 'ok' },
          ],
        },
        liveActivities: [
          { id: 'act-fail', actorId: 'a1', agentName: 'A1', status: 'error' },
          { id: 'act-done', actorId: 'a2', agentName: 'A2', status: 'ok' },
          { id: 'act-run', actorId: 'a3', agentName: 'A3', status: 'running' },
        ],
      }],
    }

    const entry = synthesizeCrossSurfaceSwarmData(org).find(item => item.sourceKind === 'group' && item.sourceId === 'grp-priority')
    const byName = Object.fromEntries((entry?.model.agents ?? []).map(agent => [agent.displayName, `${agent.status}/${agent.machineState}`]))
    expect(byName).toEqual({
      X: 'running/error',
      Y: 'failed/error',
      Z: 'running/waiting',
      W: 'inactive/done',
      A1: 'failed/error',
      A2: 'inactive/done',
      A3: 'running/executing',
    })
  })
})

describe('Org snapshot equality and Space scope', () => {
  const rows = { connected: true, people: [], teams: [], roles: [], workSessions: [] }

  it('compares snapshots that omit the optional kinds by their content', () => {
    const shared = { ...rows, groups: [], runs: [], goals: [], tasks: [], projects: [] }
    expect(sameOrgSnapshot(shared, { ...shared })).toBe(true)
    expect(sameOrgSnapshot(rows, { ...rows })).toBe(true)
    const { projects: _projects, ...noProjects } = shared
    expect(sameOrgSnapshot(noProjects, { ...noProjects })).toBe(true)
    expect(sameOrgSnapshot(rows, { ...rows, tasks: [{ id: 't', title: 'Ship', status: 'todo' }] })).toBe(false)
  })

  it('carries the Space name, following it when the name service can be observed', async () => {
    const ctx = new Context()
    let name = 'Home'
    const listeners = new Set<() => void>()
    ctx.provide('uiSpaceName' as never, {
      getSnapshot: () => name,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    } as never)
    const store = createSwarmSpaceScopeStore(ctx)
    await ctx.plugin(() => {}).await()
    expect(store.getSnapshot().name).toBe('Home')
    name = 'Team Space'
    for (const listener of listeners) listener()
    expect(store.getSnapshot().name).toBe('Team Space')

    const still = new Context()
    still.provide('uiSpaceName' as never, { getSnapshot: () => 'Fixed' } as never)
    const fixed = createSwarmSpaceScopeStore(still)
    await still.plugin(() => {}).await()
    expect(fixed.getSnapshot().name).toBe('Fixed')
  })

  it('shows one tile per capability at its highest access, with unknown plugins last', () => {
    const model = deriveUnifiedSwarmModel({
      org: {
        ...rows,
        people: [{
          id: 'nova', kind: 'agent', name: 'Nova', status: 'active',
          perms: {
            'z-plugin': 'read', '@moonweaveai/orsus-tool-bash': 'write', '@moonweaveai/orsus-tool-pwsh': 'read', 'a-plugin': 'ask',
          },
        }],
      },
      liveRunning: new Map(),
      activeRunCount: 0,
      t: makeTranslate(en, commonEn),
    })
    const tools = model.agents[0]!.tools
    expect(tools.map(tool => tool.label)).toEqual(['terminal', 'Z plugin', 'A plugin'])
    expect(tools[0]!.access).toBe('write')
  })
})
