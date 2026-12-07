// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { TeamProjection, TeamSpanId } from '@moonweaveai/cantilune-experimental-agent-team/client'
import { LocaleRuntime } from '@moonweaveai/cantilune-client-locale/client'
import { SlotRegistry } from '@moonweaveai/cantilune-client-ui-renderer/client'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { en as commonEn } from '@moonweaveai/cantilune-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@moonweaveai/cantilune-client-locale/src/locales/zh.ts'
import { en, zh } from '../src/client/locales.ts'
import {
  createOrgSnapshotStore,
  OPEN_SWARM_WAVE_EVENT,
  swarmWaveFocusStore,
  type OrgSnapshot,
} from '../src/client/org-swarm-store.ts'
import {
  deriveUnifiedSwarmModel,
  synthesizeCrossSurfaceSwarmData,
} from '../src/client/swarm-data.ts'
import { formatWallClockTime } from '../src/client/views/LiveFlowViews.tsx'
import {
  SWARM_CONFIRM_HUMAN_GATE_EVENT,
  SWARM_NAVIGATE_SOURCE_EVENT,
  SwarmWorkbench,
} from '../src/client/SwarmWorkbench.tsx'
import { apply, inject, SWARM_PANEL_ID } from '../src/client/index.ts'

afterEach(() => {
  cleanup()
  swarmWaveFocusStore.set(null)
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
        perms: { '@moonweaveai/cantilune-tool-fs': 'write' },
      },
      {
        id: 'atlas',
        kind: 'agent',
        name: 'Atlas',
        status: 'active',
        roleId: 'role-ui',
        model: 'gemini-2.5-pro',
        state: 'working',
        perms: { '@moonweaveai/cantilune-tool-web': 'read' },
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
        if (kind === 'goal') return Promise.reject(new Error('goal kind unavailable on host'))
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

describe('SwarmWorkbench + LiveFlowViews + TopologyCrewViews cross-surface UI', () => {
  const tZh = makeTranslate(zh, commonZh)
  const tEn = makeTranslate(en, commonEn)

  it('renders localized Source Badges, HumanActor gate lane aligned on wall-clock timeline, and preserves Org governance controls', async () => {
    const now = Date.now()
    const org = makeCrossSurfaceOrg(now)
    const model = deriveUnifiedSwarmModel({
      team: makeSampleSessionTeam(now),
      org,
      liveRunning: new Map([[LEAD, false], [WORKER, false]]),
      activeRunCount: 0,
      t: tZh,
      sourceLabel: '核心架构重构会话',
    })

    const onNavigateSource = vi.fn()
    const onConfirmHumanGate = vi.fn().mockResolvedValue(undefined)
    const onConfigureAgent = vi.fn()
    const onAdoptAgent = vi.fn().mockResolvedValue(undefined)

    const rendered = render(
      <SwarmWorkbench
        model={model}
        t={tZh}
        initialView="lanes"
        onNavigateSource={onNavigateSource}
        onConfirmHumanGate={onConfirmHumanGate}
        onConfigureAgent={onConfigureAgent}
        onAdoptAgent={onAdoptAgent}
      />,
    )

    // Cross-surface selector renders localized Source Badges (`消息群聊` / `项目任务` / `工作会话` / `目标`).
    const selector = rendered.container.querySelector('[data-cross-surface-selector]')
    expect(selector).not.toBeNull()
    expect(selector?.textContent).toContain('消息群聊')
    expect(selector?.textContent).toContain('项目任务')
    expect(selector?.textContent).toContain('工作会话')
    expect(selector?.textContent).toContain('目标')

    // Clicking a Source Badge invokes onNavigateSource directly.
    const taskBadge = selector?.querySelector<HTMLButtonElement>('[data-source-badge="task"][data-source-id="CAN-42"]')
    expect(taskBadge).not.toBeNull()
    fireEvent.click(taskBadge!)
    expect(onNavigateSource).toHaveBeenCalledWith('task', 'CAN-42')

    // Switch to the Messages group wave entry (`发布作战群`).
    const groupTab = screen.getByRole('tab', { name: /发布作战群/u })
    fireEvent.click(groupTab)

    // AgentLanesView header shows clickable `消息群聊` Source Badge.
    const lanesRoot = rendered.container.querySelector('[data-swarm-view="lanes"]')
    expect(lanesRoot?.getAttribute('data-lanes-aligned-now')).toBe('true')
    const lanesHeaderBadge = lanesRoot?.querySelector<HTMLButtonElement>('[data-source-badge="group"]')
    expect(lanesHeaderBadge?.textContent).toBe('消息群聊')
    fireEvent.click(lanesHeaderBadge!)
    expect(onNavigateSource).toHaveBeenCalledWith('group', 'grp-release')

    // Real local wall-clock ticks (`HH:mm:ss` + `现在 HH:mm:ss`) and live now-line align AgentActor & HumanActor lanes.
    const rulerText = rendered.container.querySelector('[data-lanes-ruler]')?.textContent ?? ''
    expect(rulerText).toContain(formatWallClockTime(now - 40_000))
    expect(rulerText).toContain('现在 ')
    expect(rendered.container.querySelector('[data-lane-now-line]')).not.toBeNull()

    // HumanActor lane displays `真人成员` + `等待真人确认` + `立即确认`, and NEVER `专项临时` or `纳管并配权`.
    const humanRow = rendered.container.querySelector('[data-lane-actor-kind="human"]')
    expect(humanRow).not.toBeNull()
    expect(humanRow?.querySelector('[data-actor-kind="human"]')?.textContent).toBe('真人成员')
    expect(humanRow?.querySelector('[data-agent-ephemeral="true"]')).toBeNull()
    expect(humanRow?.querySelector('[data-agent-action="adopt"]')).toBeNull()
    expect(humanRow?.querySelector('[data-agent-action="configure"]')).toBeNull()
    expect(humanRow?.querySelector('[data-human-gate-pill="true"]')?.textContent).toBe('等待真人确认')

    // Managed Org agent (Nova) preserves `权限与配置`; ephemeral specialist (`临时验收专员`) preserves `专项临时` + `纳管并配权`.
    const configBtn = screen.getByRole('button', { name: '权限与配置' })
    const adoptBtn = screen.getByRole('button', { name: '纳管并配权' })
    expect(rendered.container.querySelector('[data-agent-ephemeral="true"]')?.textContent).toBe('专项临时')
    fireEvent.click(configBtn)
    expect(onConfigureAgent).toHaveBeenCalledWith(expect.objectContaining({ residentId: 'nova' }))
    await act(async () => {
      fireEvent.click(adoptBtn)
      await Promise.resolve()
    })
    expect(onAdoptAgent).toHaveBeenCalledWith(expect.objectContaining({ displayName: '临时验收专员' }))

    // Clicking 1-click `立即确认` invokes onConfirmHumanGate(waveId, stepId).
    const confirmBtn = humanRow?.querySelector<HTMLButtonElement>('[data-human-gate-confirm="true"]')
    expect(confirmBtn?.textContent).toBe('立即确认')
    await act(async () => {
      fireEvent.click(confirmBtn!)
      await Promise.resolve()
    })
    expect(onConfirmHumanGate).toHaveBeenCalledWith('wave-release-7', 'step-human-signoff')

    // Topology Crew view also renders `真人成员` + `等待真人确认` + `立即确认` without ephemeral/adopt controls on human card.
    fireEvent.click(screen.getByRole('tab', { name: zh['group.topologyCrew'] }))
    const crewRoot = rendered.container.querySelector('[data-swarm-view="crew"]')
    expect(crewRoot).not.toBeNull()
    expect(crewRoot?.querySelector('[data-actor-kind="human"]')?.textContent).toBe('真人成员')
    expect(crewRoot?.querySelector('[data-human-gate-pill="true"]')?.textContent).toContain('等待真人确认')
    const crewConfirmBtn = crewRoot?.querySelector<HTMLButtonElement>('[data-human-gate-confirm="true"]')
    expect(crewConfirmBtn?.textContent).toBe('立即确认')

    rendered.unmount()

    // English dictionary check for Source Badges & HumanActor gate copy.
    const groupOnly = synthesizeCrossSurfaceSwarmData(org).find(entry => entry.sourceId === 'grp-release')!
    const enRendered = render(<SwarmWorkbench model={groupOnly.model} t={tEn} initialView="lanes" />)
    expect(enRendered.container.querySelector('[data-source-badge="group"]')?.textContent).toBe('Group Chat')
    expect(enRendered.container.querySelector('[data-actor-kind="human"]')?.textContent).toBe('Human')
    expect(enRendered.container.querySelector('[data-human-gate-pill="true"]')?.textContent).toBe('Awaiting human confirmation')
    expect(enRendered.container.querySelector('[data-human-gate-confirm="true"]')?.textContent).toBe('Confirm now')
    enRendered.unmount()
  })
})

describe('mount.ts cross-surface navigation, reverse jump, and human gate confirmation', () => {
  const tZh = makeTranslate(zh, commonZh)

  it('wires Source Badge navigation, dsh:open-swarm-wave focus jump, and respondCollabStep human gate confirmation', async () => {
    const ctx = new Context()
    const selectPanel = vi.fn()
    const openSession = vi.fn()
    const actWorkspace = vi.fn().mockResolvedValue({ ok: true })
    const loadWorkspace = vi.fn().mockResolvedValue(undefined)
    const now = Date.now()
    const org = makeCrossSurfaceOrg(now)

    ctx.provide('layout' as never, { selectPanel } as never)
    ctx.provide('sessions', {
      binding: () => undefined,
      create: vi.fn().mockResolvedValue(LEAD),
      retainInfo: () => ({
        getSnapshot: () => ({ referenceCount: 1, retainedBy: { mainView: 1 } }),
        subscribe: () => () => {},
      }),
    })
    ctx.provide('uiWorkspace', { openSession } as never)
    ctx.provide('locale', new LocaleRuntime(ctx))
    ctx.provide('workspaceStore' as never, {
      getSnapshot: () => ({
        link: 'live',
        kinds: {
          person: { items: org.people },
          team: { items: org.teams },
          role: { items: org.roles },
          session: { items: [] },
          group: { items: org.groups },
          run: { items: org.runs },
          goal: { items: org.goals },
        },
      }),
      subscribe: () => () => undefined,
      load: loadWorkspace,
      act: actWorkspace,
    } as never)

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

    // 1. Source Badge navigation across all 4 surface kinds.
    window.dispatchEvent(new CustomEvent(SWARM_NAVIGATE_SOURCE_EVENT, {
      detail: { sourceKind: 'group', sourceId: 'grp-release' },
    }))
    expect(selectPanel).toHaveBeenCalledWith('comms-messages')

    window.dispatchEvent(new CustomEvent(SWARM_NAVIGATE_SOURCE_EVENT, {
      detail: { sourceKind: 'task', sourceId: 'CAN-42' },
    }))
    expect(selectPanel).toHaveBeenCalledWith('projects')

    window.dispatchEvent(new CustomEvent(SWARM_NAVIGATE_SOURCE_EVENT, {
      detail: { sourceKind: 'goal', sourceId: 'goal-reliability' },
    }))
    expect(selectPanel).toHaveBeenCalledWith('goals')

    window.dispatchEvent(new CustomEvent(SWARM_NAVIGATE_SOURCE_EVENT, {
      detail: { sourceKind: 'session', sourceId: LEAD },
    }))
    expect(selectPanel).toHaveBeenCalledWith(null)
    expect(openSession).toHaveBeenCalledWith(LEAD)

    // 2. Reverse jump from Messages (`dsh:open-swarm-wave`) opens Swarm panel and focuses the matching wave in SwarmWorkbench.
    window.dispatchEvent(new CustomEvent(OPEN_SWARM_WAVE_EVENT, {
      detail: { waveId: 'wave-release-7', groupId: 'grp-release' },
    }))
    expect(selectPanel).toHaveBeenCalledWith(SWARM_PANEL_ID)

    const model = deriveUnifiedSwarmModel({
      team: makeSampleSessionTeam(now),
      org,
      liveRunning: new Map([[LEAD, false], [WORKER, false]]),
      activeRunCount: 0,
      t: tZh,
      sourceLabel: '核心架构重构会话',
    })
    const workbench = render(<SwarmWorkbench model={model} t={tZh} initialView="org" />)
    expect(workbench.container.querySelector('[data-swarm-workbench]')?.getAttribute('data-active-source-kind')).toBe('group')
    expect(workbench.container.querySelector('[data-swarm-view="lanes"]')).not.toBeNull()
    expect(workbench.container.querySelector('[data-actor-kind="human"]')?.textContent).toBe('真人成员')
    workbench.unmount()

    // 3. Human gate 1-click confirm calls workspaceStore.act('respondCollabStep', { waveId, stepId, verdict: 'confirm' }).
    await act(async () => {
      let done!: () => void
      const settled = new Promise<void>((resolve) => { done = resolve })
      window.dispatchEvent(new CustomEvent(SWARM_CONFIRM_HUMAN_GATE_EVENT, {
        detail: {
          waveId: 'wave-release-7',
          stepId: 'step-human-signoff',
          claim: () => ({ resolve: done, reject: () => { done() } }),
        },
      }))
      await settled
    })
    expect(actWorkspace).toHaveBeenCalledWith('respondCollabStep', {
      waveId: 'wave-release-7',
      stepId: 'step-human-signoff',
      verdict: 'confirm',
    })
    expect(loadWorkspace).toHaveBeenCalledWith('group')

    await fiber.dispose()
    expect(swarmWaveFocusStore.getSnapshot()).toBeNull()
  })
})
