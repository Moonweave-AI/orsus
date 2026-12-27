import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { lookupCollabCoordinator } from '../src/mission-scheduler.ts'
import { isCollaborativeTaskPrompt, routeGroupTurn, type RoomAgentProfile } from '../src/turn-router.ts'
import { setup } from './harness.ts'

const THREE_AGENTS: readonly RoomAgentProfile[] = [
  { resident: 'role-a', name: 'test role A', role: 'Lead Architect' },
  { resident: 'role-b', name: 'test role B', role: 'Risk Analyst' },
  { resident: 'role-c', name: 'test role C', role: 'Systems Engineer' },
]

describe('multi-party turn router', () => {
  it('distinguishes substantive collaborative tasks from lightweight conversational prompts', () => {
    expect(isCollaborativeTaskPrompt('请你们三人协同调研 agent harness 领域的最新进展')).toBe(true)
    expect(isCollaborativeTaskPrompt('请分别分析架构演进和主流开源框架')).toBe(true)
    expect(isCollaborativeTaskPrompt('你们有什么想说的吗')).toBe(false)
    expect(isCollaborativeTaskPrompt('好的，可以')).toBe(false)
    expect(isCollaborativeTaskPrompt('OK，其他人有什么想说的吗')).toBe(false)
  })

  it('routes short follow-up affirmations like "好的，可以" to the previous active speaker instead of fixed lead', async () => {
    const decision = await routeGroupTurn(undefined, undefined, {
      text: '好的，可以',
      strippedText: '好的，可以',
      groupName: 'Research Group',
      groupOutcome: 'Research agent harness advances',
      leadAgentId: 'role-a',
      explicitAgents: [],
      mentionedHumans: [],
      rosterAgents: THREE_AGENTS,
      recentTurns: [
        { authorKind: 'agent', authorId: 'role-a', authorName: 'test role A', text: '我先确认在线。' },
        { authorKind: 'agent', authorId: 'role-c', authorName: 'test role C', text: '我可以把以上内容整理成正式草案，请指示是否需要生成？' },
      ],
    })
    expect(decision.kind).toBe('direct-single')
    expect(decision.targetAgents).toEqual(['role-c'])
  })

  it('routes open-floor solicitations like "OK，其他人有什么想说的吗" to non-recent teammates in conversational-multi mode', async () => {
    const decision = await routeGroupTurn(undefined, undefined, {
      text: 'OK，其他人有什么想说的吗',
      strippedText: 'OK，其他人有什么想说的吗',
      groupName: 'Research Group',
      groupOutcome: 'Research agent harness advances',
      leadAgentId: 'role-a',
      explicitAgents: [],
      mentionedHumans: [],
      rosterAgents: THREE_AGENTS,
      recentTurns: [
        { authorKind: 'agent', authorId: 'role-c', authorName: 'test role C', text: '这是我的整理草案。' },
        { authorKind: 'agent', authorId: 'role-a', authorName: 'test role A', text: '我补充两点意见。' },
      ],
    })
    expect(decision.kind).toBe('conversational-multi')
    expect(decision.targetAgents).toEqual(['role-b', 'role-c'])
  })

  it('routes explicit multi-agent casual questions to conversational-multi instead of forcing wave work slices', async () => {
    const decision = await routeGroupTurn(undefined, undefined, {
      text: '@test role B @test role C 你们有什么想说的吗',
      strippedText: '你们有什么想说的吗',
      groupName: 'Research Group',
      groupOutcome: 'Research agent harness advances',
      leadAgentId: 'role-a',
      explicitAgents: ['role-b', 'role-c'],
      mentionedHumans: [],
      rosterAgents: THREE_AGENTS,
      recentTurns: [],
    })
    expect(decision.kind).toBe('conversational-multi')
    expect(decision.targetAgents).toEqual(['role-b', 'role-c'])
  })

  it('routes explicit multi-agent research prompts to collaborative-task', async () => {
    const decision = await routeGroupTurn(undefined, undefined, {
      text: '@test role A @test role B @test role C 请你们三人协同调研 agent harness 领域的最新进展',
      strippedText: '请你们三人协同调研 agent harness 领域的最新进展',
      groupName: 'Research Group',
      groupOutcome: 'Research agent harness advances',
      leadAgentId: 'role-a',
      explicitAgents: ['role-a', 'role-b', 'role-c'],
      mentionedHumans: [],
      rosterAgents: THREE_AGENTS,
      recentTurns: [],
    })
    expect(decision.kind).toBe('collaborative-task')
    expect(decision.targetAgents).toEqual(['role-a', 'role-b', 'role-c'])
  })

  it('sends a message that names two agents without @ to both, in the order they are named', async () => {
    const decision = await routeGroupTurn(undefined, undefined, {
      text: '让 test role C 和 test role B 说说',
      strippedText: '让 test role C 和 test role B 说说',
      groupName: 'Research Group',
      groupOutcome: 'Research agent harness advances',
      leadAgentId: 'role-a',
      explicitAgents: [],
      mentionedHumans: [],
      rosterAgents: THREE_AGENTS,
      recentTurns: [],
    })
    expect(decision.targetAgents).toEqual(['role-c', 'role-b'])
  })

  it('keeps human-only side chat silent so agents do not interrupt', async () => {
    const decision = await routeGroupTurn(undefined, undefined, {
      text: '@Ada 你晚点有空聊一下吗',
      strippedText: '你晚点有空聊一下吗',
      groupName: 'Research Group',
      groupOutcome: 'Research agent harness advances',
      leadAgentId: 'role-a',
      explicitAgents: [],
      mentionedHumans: [{ kind: 'human', principal: 'user-ada' }],
      rosterAgents: THREE_AGENTS,
      recentTurns: [],
    })
    expect(decision.kind).toBe('human-only')
    expect(decision.targetAgents).toEqual([])
  })

  it('ignores transient error notices when identifying the previous active speaker', async () => {
    const decision = await routeGroupTurn(undefined, undefined, {
      text: '好的，继续吧',
      strippedText: '好的，继续吧',
      groupName: 'Research Group',
      groupOutcome: 'Research agent harness advances',
      leadAgentId: 'role-a',
      explicitAgents: [],
      mentionedHumans: [],
      rosterAgents: THREE_AGENTS,
      recentTurns: [
        { authorKind: 'agent', authorId: 'role-b', authorName: 'test role B', text: '我可以继续分析风险边界，需要展开吗？' },
        { authorKind: 'agent', authorId: 'role-a', authorName: 'test role A', text: 'Unable to reply: missing API key' },
      ],
    })
    expect(decision.kind).toBe('direct-single')
    expect(decision.targetAgents).toEqual(['role-b'])
  })
})

describe('end-to-end group routing and bounded peer handoffs', () => {
  it('routes follow-ups and open-floor prompts accurately in live space-chat and executes bounded peer @mention handoffs', async () => {
    const host = await setup({ config: { agentsAtOnce: 1 } })
    host.resident('role-a', 'test role A')
    host.resident('role-b', 'test role B')
    host.resident('role-c', 'test role C')

    const deliveredTo: { resident: string; text: string }[] = []
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => {
        const rec = message as { readonly content?: readonly { readonly text?: string }[] }
        deliveredTo.push({ resident: id, text: rec.content?.map(b => b.text ?? '').join('\n') ?? '' })
      },
      followup: (message: unknown) => {
        const rec = message as { readonly content?: readonly { readonly text?: string }[] }
        deliveredTo.push({ resident: id, text: rec.content?.map(b => b.text ?? '').join('\n') ?? '' })
      },
    })) as never

    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', {
      name: 'Agent Harness Lab',
      members: [host.member, 'role-a', 'role-b', 'role-c'],
      lead: 'role-a',
    })
    if (!made.ok) throw new Error('createGroup failed')
    const conv = made.value as string

    // 1. Casual multi-agent question delivers strictly 1-at-a-time WITHOUT a wave assignment.
    await host.act(actor, 'sendMessage', { conv, text: '@test role B @test role C 你们有什么想说的吗' })
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-b'])
    expect(deliveredTo[0]?.text).toContain('<floor_control>')
    expect(deliveredTo[0]?.text).not.toContain('<wave_assignment>')
    expect(lookupCollabCoordinator(host.domain)?.activeWaveForThread(conv)).toBeUndefined()

    // Role B finishes -> floor controller automatically advances to Role C with Role B's reply in <room_blackboard>.
    host.ctx.emit('session/event', { id: SessionId('sess-role-b') } as never, {
      seq: 1,
      type: 'assistant/message',
      data: { message: { id: 'b-intro', content: [{ type: 'text', text: '我先说一下架构观察。' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-b') } as never, {
      seq: 2,
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await host.settle()
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-b', 'role-c'])
    expect(deliveredTo[1]?.text).toContain('我先说一下架构观察')

    // 2. Role C posts a reply offering next steps -> user says "好的，可以" -> routes to Role C, NOT Lead Role A!
    host.ctx.emit('session/event', { id: SessionId('sess-role-c') } as never, {
      seq: 1,
      type: 'assistant/message',
      data: { message: { id: 'c-offer', content: [{ type: 'text', text: '我可以整理一份对比表，需要我直接发出吗？' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-c') } as never, {
      seq: 2,
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await host.settle()

    deliveredTo.length = 0
    await host.act(actor, 'sendMessage', { conv, text: '好的，可以' })
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-c'])

    // 3. Role C replies and hands off to @test role B -> wakes Role B cleanly!
    deliveredTo.length = 0
    host.ctx.emit('session/event', { id: SessionId('sess-role-c') } as never, {
      seq: 3,
      type: 'assistant/message',
      data: { message: { id: 'c-handoff', content: [{ type: 'text', text: '对比表已完成，请 @test role B 补充评测基准部分。' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-c') } as never, {
      seq: 4,
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'completed' } },
    } as never)
    await host.settle()
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-b'])

    // 4. Role B replies back to @test role C -> allowed (C -> B -> C -> B up to MAX_PAIR_EXCHANGES = 3), then 4th bounce is capped!
    deliveredTo.length = 0
    host.ctx.emit('session/event', { id: SessionId('sess-role-b') } as never, {
      seq: 3,
      type: 'assistant/message',
      data: { message: { id: 'b-reply', content: [{ type: 'text', text: '评测基准已补齐，@test role C 你再看看。' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-b') } as never, {
      seq: 4,
      type: 'turn/end',
      data: { turn: 2, reason: { kind: 'completed' } },
    } as never)
    await host.settle()
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-c'])

    deliveredTo.length = 0
    host.ctx.emit('session/event', { id: SessionId('sess-role-c') } as never, {
      seq: 5,
      type: 'assistant/message',
      data: { message: { id: 'c-bounce-3', content: [{ type: 'text', text: '再麻烦 @test role B 看一眼。' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-c') } as never, {
      seq: 6,
      type: 'turn/end',
      data: { turn: 3, reason: { kind: 'completed' } },
    } as never)
    await host.settle()
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-b'])

    deliveredTo.length = 0
    host.ctx.emit('session/event', { id: SessionId('sess-role-b') } as never, {
      seq: 5,
      type: 'assistant/message',
      data: { message: { id: 'b-bounce-4', content: [{ type: 'text', text: '收到，再回 @test role C。' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-b') } as never, {
      seq: 6,
      type: 'turn/end',
      data: { turn: 3, reason: { kind: 'completed' } },
    } as never)
    await host.settle()
    // Role C handed this work over, so the result comes back to it; its mention of nobody ends the chain.
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-c'])
    expect(deliveredTo[0]?.text).toContain('The teammates you handed work to have finished.')
    deliveredTo.length = 0
    host.ctx.emit('session/event', { id: SessionId('sess-role-c') } as never, {
      seq: 7,
      type: 'turn/end',
      data: { turn: 4, reason: { kind: 'completed' } },
    } as never)
    await host.settle()
    expect(deliveredTo).toEqual([])

    // 5. User addresses @everyone -> starts sequentially with Lead Role A (leaving Role B & Role C queued after A)!
    deliveredTo.length = 0
    await host.act(actor, 'sendMessage', { conv, text: '@everyone 还有什么补充吗' })
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-a'])
    expect(deliveredTo[0]?.text).not.toContain('<wave_assignment>')
    host.ctx.emit('session/event', { id: SessionId('sess-role-a') } as never, {
      seq: 1,
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await host.settle()
    expect(deliveredTo.map(d => d.resident)).toEqual(['role-a', 'role-b'])
  })
})
