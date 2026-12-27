/** Cybernetic Blackboard Mission Scheduler & Ground-Truth Delta Verifier tests. */
import { Context } from '@moonweaveai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId, ChatMessageId, frameChatMessage, frameMissionStep } from '@moonweaveai/orsus-experimental-space-chat'
import {
  createMissionScheduler,
  decideNextTick,
  detectPlaceholderOrFluff,
  matchNamedRosterAgents,
  parseMissionRoster,
  requiresSpaceArtifactIntent,
  verifyMissionTurnDelta,
  type MissionBlackboard,
} from '../src/mission-scheduler.ts'
import type { CommsContext } from '../src/core.ts'
import type { RoomAgentProfile } from '../src/turn-router.ts'

const ROSTER: readonly RoomAgentProfile[] = [
  { resident: 'res-a', name: 'test role A', role: 'Lead Analyst' },
  { resident: 'res-b', name: 'test role B', role: 'Handoff Coordinator' },
  { resident: 'res-c', name: 'test role C', role: 'Lead Researcher' },
]

describe('mission-scheduler', () => {
  it('resolves full names and shared-prefix shorthands and keeps standby B silent until C and A finish', async () => {
    const prompt = 'test role C 调研最新成果，test role A 辅助 C，test role B 等待交接'
    const parsed = parseMissionRoster(prompt, ROSTER, [], 'res-a')
    expect(parsed.leadAgentId).toBe(ResidentId('res-c'))
    expect(parsed.members.map(m => [m.id, m.stance])).toEqual([
      [ResidentId('res-c'), 'lead'],
      [ResidentId('res-a'), 'contributor'],
      [ResidentId('res-b'), 'standby'],
    ])

    const blackboard: MissionBlackboard = {
      missionId: 'm-1',
      channelId: ChannelId('ch-1'),
      spaceId: 'sp-1',
      triggerMessageId: ChatMessageId('msg-1'),
      userGoal: prompt,
      requiresSpaceArtifact: false,
      requiresResearch: true,
      leadAgentId: parsed.leadAgentId,
      roster: parsed.members,
      findings: [],
      verifiedArtifacts: [],
      dispatchedCounts: new Map(),
      tickCount: 0,
      status: 'running',
      updatedAt: 1,
    }

    // Tick 1: C must go first; B must NOT blurt early.
    const t1 = await decideNextTick(undefined, undefined, blackboard)
    expect(t1).toMatchObject({ op: 'dispatch', agentId: ResidentId('res-c'), expectedDelta: 'tool-grounded-findings' })
    blackboard.findings.push({
      seq: 1, agentId: 'res-c', agentName: 'test role C',
      summary: 'Found paper X (https://arxiv.org/abs/2601.00001)', toolCallsCount: 2,
      claimedUrls: ['https://arxiv.org/abs/2601.00001'], artifactIds: [],
    })

    // Tick 2: A supplements C; B STILL waits.
    const t2 = await decideNextTick(undefined, undefined, blackboard)
    expect(t2).toMatchObject({ op: 'dispatch', agentId: ResidentId('res-a'), expectedDelta: 'tool-grounded-findings' })
    blackboard.findings.push({
      seq: 2, agentId: 'res-a', agentName: 'test role A',
      summary: 'Verified benchmark Y (https://example.org/bench)', toolCallsCount: 1,
      claimedUrls: ['https://example.org/bench'], artifactIds: [],
    })

    // Tick 3: Now upstream findings exist -> B receives handoff!
    const t3 = await decideNextTick(undefined, undefined, blackboard)
    expect(t3).toMatchObject({ op: 'dispatch', agentId: ResidentId('res-b'), roleLabel: 'handoff-receiver' })
    blackboard.findings.push({
      seq: 3, agentId: 'res-b', agentName: 'test role B',
      summary: 'Received handoff from C and A.', toolCallsCount: 0,
      claimedUrls: [], artifactIds: [],
    })

    // Tick 4: Complete.
    const t4 = await decideNextTick(undefined, undefined, blackboard)
    expect(t4).toEqual({ op: 'complete' })
  })

  it('resolves shorthand names in "test role C 和 B、A 合作做一个最新成果进展表，然后放在空间中" and requires a Space artifact', async () => {
    const prompt = 'test role C 和 B、A 合作做一个最新成果进展表，然后放在空间中'
    expect(requiresSpaceArtifactIntent(prompt)).toBe(true)
    const matched = matchNamedRosterAgents(prompt, ROSTER)
    expect(matched.map(m => m.id)).toEqual(['res-c', 'res-b', 'res-a'])

    const parsed = parseMissionRoster(prompt, ROSTER, matched.map(m => m.id), 'res-a')
    expect(parsed.leadAgentId).toBe(ResidentId('res-c'))

    const blackboard: MissionBlackboard = {
      missionId: 'm-2',
      channelId: ChannelId('ch-1'),
      spaceId: 'sp-1',
      triggerMessageId: ChatMessageId('msg-2'),
      userGoal: prompt,
      requiresSpaceArtifact: true,
      requiresResearch: true,
      leadAgentId: parsed.leadAgentId,
      roster: parsed.members,
      findings: [
        { seq: 1, agentId: 'res-c', agentName: 'test role C', summary: 'Findings C', toolCallsCount: 1, claimedUrls: ['https://a.test'], artifactIds: [] },
        { seq: 2, agentId: 'res-b', agentName: 'test role B', summary: 'Findings B', toolCallsCount: 1, claimedUrls: ['https://b.test'], artifactIds: [] },
        { seq: 3, agentId: 'res-a', agentName: 'test role A', summary: 'Findings A', toolCallsCount: 1, claimedUrls: ['https://c.test'], artifactIds: [] },
      ],
      verifiedArtifacts: [],
      dispatchedCounts: new Map(),
      tickCount: 3,
      status: 'running',
      updatedAt: 1,
    }

    // Cannot complete without verified Space artifact: dispatches user-named lead C with expectedDelta='space-artifact'.
    const synthTick = await decideNextTick(undefined, undefined, blackboard)
    expect(synthTick).toMatchObject({ op: 'dispatch', agentId: ResidentId('res-c'), expectedDelta: 'space-artifact' })
  })

  it('intercepts [待填充] skeleton tables and verbal Space-doc lies, self-healing via in-place retry until real pageId exists', async () => {
    expect(detectPlaceholderOrFluff('| 模型 | [待填充] |')).toBeDefined()
    expect(detectPlaceholderOrFluff('好的，我将配合调研。')).toBeDefined()

    // 1. Placeholder table rejected
    const badTable = verifyMissionTurnDelta({
      expectedDelta: 'tool-grounded-findings',
      replyText: '| 方向 | 成果 |\n|---|---|\n| Agent | [待填充] |',
      metrics: { toolCallsCount: 1, successfulTools: ['web_search'], researchToolsAvailable: true, turnArtifacts: [] },
      missionArtifacts: [],
      userGoal: '调研最新成果',
    })
    expect(badTable.ok).toBe(false)

    // 2. Verbal lie without workspace_act rejected
    const lie = verifyMissionTurnDelta({
      expectedDelta: 'space-artifact',
      replyText: '我已经在空间中创建好了《最新成果进展表》文档，请查收！',
      metrics: { toolCallsCount: 0, successfulTools: [], researchToolsAvailable: true, turnArtifacts: [] },
      missionArtifacts: [],
      userGoal: '做一个最新成果进展表，然后放在空间中',
    })
    expect(lie.ok).toBe(false)
    if (!lie.ok) expect(lie.correctivePrompt).toContain('createDoc')

    // 3. End-to-end scheduler retry & page ref attachment
    const ctx = new Context()
    const deliveredMessages: string[] = []
    const fakeAgent = {
      id: 'sess-c',
      status: 'idle',
      session: { id: 'sess-c' },
      followup: vi.fn((msg: { content: { text: string }[] }) => {
        deliveredMessages.push(msg.content[0]?.text ?? '')
      }),
      steer: vi.fn((msg: { content: { text: string }[] }) => {
        deliveredMessages.push(msg.content[0]?.text ?? '')
      }),
      abort: vi.fn(),
    }
    ctx.provide('agents', { get: (id: string) => id === 'sess-c' ? fakeAgent : undefined } as never)
    ctx.provide('spaceRegistry', {
      getPage: (id: string) => id === 'page-99' ? { id: 'page-99', title: '最新成果进展表', headRevisionId: 'rev-2' } : undefined,
      listRevisions: (id: string) => id === 'page-99' ? [{ id: 'rev-2', text: '# 最新成果进展表\n| 团队 | 进展 |\n|---|---|\n| Moonweave | 2026 |' }] : [],
    } as never)

    const c = {
      chat: {
        channel: () => undefined,
        postMessage: vi.fn(async () => ({
          message: { id: ChatMessageId('m-post') },
          deliveries: [{ status: 'delivered', resident: ResidentId('res-c'), mode: 'activated', via: 'direct', sessionId: 'sess-c' }],
        })),
      },
      residents: { get: (id: string) => ({ id, name: ROSTER.find(r => r.resident === id)?.name ?? id, state: 'active', charter: { personaPage: { spaceId: 'sp-1' } } }) },
      registry: { getPrincipal: () => undefined, listMembers: () => [], listSpaces: () => [] },
      revs: { bump: () => 1 },
      inbox: { onChange: () => () => {} },
      workspace: { announce: vi.fn(), registerAction: () => () => {} },
      limits: { inboxWindow: 500, agentsAtOnce: 3, turnSilenceMs: 180_000, toolSilenceMs: 1_800_000 },
      now: () => 1000,
    } as never as CommsContext

    const scheduler = createMissionScheduler(ctx, c)
    await scheduler.startMission({
      channelId: ChannelId('ch-1'),
      spaceId: 'sp-1',
      triggerMessageId: ChatMessageId('msg-space'),
      userGoal: 'test role C 做一个最新成果进展表，然后放在空间中',
      roster: [ROSTER[2]!],
      explicitTargets: ['res-c'],
      defaultLeadId: 'res-c',
    })

    expect(scheduler.shouldBufferTurn('ch-1', 'res-c')).toBe(true)
    const running = scheduler.activeWave('ch-1')
    expect(running?.startedAt).toBe(1000)
    expect(running?.steps[0]).toMatchObject({ status: 'running', startedAt: 1000 })
    expect(running?.steps[0]).not.toHaveProperty('endedAt')

    // Attempt 1: model lies without calling workspace_act -> intercepted & retried off-screen!
    const retry1 = await scheduler.handleTurnSettled(
      'sess-c', ChannelId('ch-1'), ResidentId('res-c'),
      '已在空间中创建好文档！',
      { toolCallsCount: 0, successfulTools: [], researchToolsAvailable: true, turnArtifacts: [] },
    )
    expect(retry1).toEqual({ action: 'retry' })
    expect(deliveredMessages.length).toBe(1)
    expect(deliveredMessages[0]).toContain('createDoc')

    // Attempt 2: model invokes real createDoc + writeDoc -> verified & published with page ChatRef!
    scheduler.observeToolResult('sess-c', ChannelId('ch-1'), ResidentId('res-c'), 'workspace_act', {
      message: { content: JSON.stringify({ ok: true, action: 'createDoc', value: { id: 'page-99' }, target: { id: 'page-99', label: '最新成果进展表' } }) },
    })
    scheduler.observeToolResult('sess-c', ChannelId('ch-1'), ResidentId('res-c'), 'workspace_act', {
      message: { content: JSON.stringify({ ok: true, action: 'writeDoc', value: { id: 'page-99', headRevisionId: 'rev-2' }, target: { id: 'page-99', label: '最新成果进展表' } }) },
    })
    const settled = await scheduler.handleTurnSettled(
      'sess-c', ChannelId('ch-1'), ResidentId('res-c'),
      '已完成《最新成果进展表》并写入空间，点击下方卡片可直接查看。',
      { toolCallsCount: 2, successfulTools: ['workspace_act', 'workspace_act'], researchToolsAvailable: true, turnArtifacts: [] },
    )
    expect(settled).toEqual({
      action: 'publish',
      text: '已完成《最新成果进展表》并写入空间，点击下方卡片可直接查看。',
      refs: [{ kind: 'page', id: 'page-99' }],
    })
    scheduler.dispose()
  })

  it('frames mission directives with blackboard_state while suppressing raw chatty transcript', () => {
    const lines = frameMissionStep({
      missionId: 'm-1',
      role: 'space-synthesizer',
      microDirective: 'Create Space doc',
      expectedDelta: 'space-artifact',
      verifiedFindings: [{ agentName: 'test role C', summary: 'Found X', urls: ['https://x.test'] }],
      verifiedArtifacts: [],
      suppressRawTranscript: true,
    }).join('\n')
    expect(lines).toContain('<blackboard_state>')
    expect(lines).toContain('https://x.test')
    expect(lines).toContain('createDoc')
    expect(lines).toContain('writeDoc')

    const framed = frameChatMessage(
      { author: { kind: 'human', principal: 'u1' }, channelId: ChannelId('ch-1'), refs: [], content: 'go' },
      {
        name: 'Team', outcome: 'Research', lead: 'res-a',
        members: [{ resident: 'res-c', name: 'test role C' }],
        addressed: 'mention',
        recentTranscript: [{ at: 1, authorLabel: 'test role A', content: 'SHOULD_NOT_BE_PARROTED [待填充]' }],
        missionDirective: {
          missionId: 'm-1', role: 'contributor', microDirective: 'Search new sources',
          expectedDelta: 'tool-grounded-findings', verifiedFindings: [], verifiedArtifacts: [],
          suppressRawTranscript: true,
        },
      },
    )
    expect(framed).not.toContain('SHOULD_NOT_BE_PARROTED')
    expect(framed).toContain('<atomic_execution_directive>')
  })

  it('forces space-artifact on the final synthesis tick even if an LLM coordinator suggests tool-grounded-findings', async () => {
    const blackboard: MissionBlackboard = {
      missionId: 'm-space-force',
      channelId: ChannelId('ch-1'),
      spaceId: 'sp-1',
      triggerMessageId: ChatMessageId('msg-1'),
      userGoal: '汇总并把报告放到空间里',
      leadAgentId: ResidentId('res-c'),
      roster: [
        { id: ResidentId('res-c'), name: 'test role C', stance: 'lead' },
        { id: ResidentId('res-b'), name: 'test role B', stance: 'contributor' },
      ],
      requiresResearch: true,
      requiresSpaceArtifact: true,
      findings: [
        {
          seq: 1,
          agentId: 'res-c',
          agentName: 'test role C',
          summary: 'Finding C',
          toolCallsCount: 1,
          claimedUrls: ['https://c.example'],
          artifactIds: [],
        },
        {
          seq: 2,
          agentId: 'res-b',
          agentName: 'test role B',
          summary: 'Finding B',
          toolCallsCount: 1,
          claimedUrls: ['https://b.example'],
          artifactIds: [],
        },
      ],
      verifiedArtifacts: [],
      dispatchedCounts: new Map(),
      tickCount: 2,
      status: 'running',
      updatedAt: 2,
    }

    const fakeCtx = new Context()
    fakeCtx.provide('llm' as never, {
      get: () => ({
        complete: async () => ({
          message: {
            content: JSON.stringify({
              op: 'dispatch',
              agentId: 'res-c',
              roleLabel: 'lead',
              microDirective: 'Write more research findings',
              expectedDelta: 'tool-grounded-findings',
            }),
          },
        }),
      }),
      list: () => [{ id: 'mock-provider', models: ['mock-model'] }],
    } as never)
    const fakeComms = {
      residents: {
        get: () => ({ state: 'active', charter: { capabilities: { model: 'mock-provider/mock-model' } } }),
      },
    } as never

    const command = await decideNextTick(fakeCtx, fakeComms, blackboard)
    expect(command.op).toBe('dispatch')
    if (command.op === 'dispatch') {
      expect(command.expectedDelta).toBe('space-artifact')
      expect(command.agentId).toBe(ResidentId('res-c'))
      expect(command.microDirective).toContain('writeDoc')
    }
  })

  it('detects existing-doc Space merge/dedup intent and rejects zero-tool regurgitation, online-checks, and copy-paste cop-outs', () => {
    const prompt = 'test role C 能协同A和B全面铺开调查，并把调查结果写入本地空间的已有文档中吗，并清除重复的文档内容'
    expect(requiresSpaceArtifactIntent(prompt)).toBe(true)

    expect(detectPlaceholderOrFluff('我在这里确认在线，当前的工作环境可进行全面访问。如果需要进行文档整理或其他协作，请随时告诉我！我会积极推动相关任务。')).toBeDefined()
    expect(detectPlaceholderOrFluff('明白。请直接复制以下内容到汇总文档中，供你们快速粘贴：https://example.com')).toBeDefined()

    const zeroToolWithStaleUrls = verifyMissionTurnDelta({
      expectedDelta: 'tool-grounded-findings',
      replyText: '整理如下：https://www.langchain.com/resources/ai-agent-frameworks 和 https://arxiv.org/abs/2610.15150',
      metrics: { toolCallsCount: 0, successfulTools: [], researchToolsAvailable: true, turnArtifacts: [] },
      missionArtifacts: [],
      userGoal: prompt,
    })
    expect(zeroToolWithStaleUrls.ok).toBe(false)
  })
})
