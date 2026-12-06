/**
 * Grok Bot / OpenMausBot sequential floor controller, quote/code-safe parsing,
 * `(pass)` suppression, `stop` cancellation, RoomPostBudget anti-loop rules,
 * and sequential collaborative waves with Lead synthesis.
 */

import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import { SessionId } from '@moonweaveai/dsh-session/types'
import {
  RoomPostBudget, addressesEveryone, isPassReply, isStopCommand, maskQuotedAndCode,
} from '../src/floor-controller.ts'
import { setup } from './harness.ts'

describe('OpenMausBot / Grok Bot pure room helpers', () => {
  it('masks fenced code blocks, blockquotes, and inline code while preserving string length', () => {
    const raw = [
      '> @Scout quoted line',
      'Normal @Maker mention',
      'Inline `@Scout` code',
      '```ts',
      'const ping = "@Scout stop"',
      '```',
    ].join('\n')
    const masked = maskQuotedAndCode(raw)
    expect(masked.length).toBe(raw.length)
    expect(masked).toContain('Normal @Maker mention')
    expect(masked).not.toContain('@Scout')
    expect(masked).not.toContain('stop')
  })

  it('recognizes @everyone, stop commands, and (pass) replies accurately', () => {
    expect(addressesEveryone('@everyone please check in')).toBe(true)
    expect(addressesEveryone('请 @所有人 回复')).toBe(true)
    expect(addressesEveryone('`@everyone` in code')).toBe(false)
    expect(addressesEveryone('> @all quoted')).toBe(false)

    expect(isStopCommand('stop')).toBe(true)
    expect(isStopCommand('/stop')).toBe(true)
    expect(isStopCommand('停止')).toBe(true)
    expect(isStopCommand('Please stop and explain why the cache failed in detail')).toBe(false)

    expect(isPassReply('(pass)')).toBe(true)
    expect(isPassReply('  [pass]  ')).toBe(true)
    expect(isPassReply('NO_REPLY')).toBe(true)
    expect(isPassReply('I pass the ball to @Scout')).toBe(false)
  })

  it('enforces RoomPostBudget duplicate suppression, A->B->A pair cap, and 3-bot ring loop breaking', () => {
    const budget = new RoomPostBudget()
    expect(budget.canPostReply('a', 'Hello world', 1000)).toBe(true)
    expect(budget.canPostReply('a', '  hello   world ', 5000)).toBe(false)
    expect(budget.canPostReply('a', 'hello world', 65_000)).toBe(true)

    // Allow A -> B -> A, then block 3rd bounce A -> B.
    expect(budget.filterPeerHandoffs('a', ['b'])).toEqual(['b'])
    budget.recordSpeaker('a')
    expect(budget.filterPeerHandoffs('b', ['a'])).toEqual(['a'])
    budget.recordSpeaker('b')
    expect(budget.filterPeerHandoffs('a', ['b'])).toEqual([])

    // Reset on human turn and verify 3-bot ring A -> B -> C -> A is blocked.
    budget.onHumanTurn()
    budget.recordSpeaker('a')
    budget.recordSpeaker('b')
    budget.recordSpeaker('c')
    expect(budget.closesRing('c', 'a')).toBe(true)
    expect(budget.filterPeerHandoffs('c', ['a'])).toEqual([])
  })
})

describe('Sequential floor controller and collaborative waves end-to-end', () => {
  it('delivers @A @B @C strictly 1-at-a-time, projects floorQueue, suppresses (pass), and supports stop', async () => {
    const host = await setup()
    host.resident('role-a', 'test role A')
    host.resident('role-b', 'test role B')
    host.resident('role-c', 'test role C')

    const delivered: Array<{ resident: string; text: string }> = []
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => {
        const rec = message as { readonly content?: readonly { readonly text?: string }[] }
        delivered.push({ resident: id, text: rec.content?.map(part => part.text ?? '').join('\n') ?? '' })
      },
      followup: (message: unknown) => {
        const rec = message as { readonly content?: readonly { readonly text?: string }[] }
        delivered.push({ resident: id, text: rec.content?.map(part => part.text ?? '').join('\n') ?? '' })
      },
    })) as never

    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', {
      name: 'Grok Bot Room',
      members: [host.member, 'role-a', 'role-b', 'role-c'],
      lead: 'role-a',
    })
    if (!made.ok) throw new Error('createGroup failed')
    const conv = made.value as string

    // Send multi-mention greeting: ONLY role-a starts immediately!
    const sent = await host.act(actor, 'sendMessage', {
      conv,
      text: '@test role A @test role B @test role C 你好，请简短回复确认在线',
    })
    expect(sent.ok).toBe(true)
    expect(delivered.map(d => d.resident)).toEqual(['role-a'])
    expect(delivered[0]?.text).toContain('Speaker 1 of 3')
    expect(host.domain.get('group', conv as never, actor)?.['floorQueue']).toEqual({
      speaking: 'role-a',
      position: 1,
      total: 3,
      waiting: ['role-b', 'role-c'],
    })

    // Role A posts its reply and finishes -> Role B starts and sees Role A in <room_blackboard>.
    host.ctx.emit('session/event', { id: SessionId('sess-role-a') } as never, {
      seq: 1,
      type: 'assistant/message',
      data: { message: { id: 'a-1', content: [{ type: 'text', text: 'A 在线，准备就绪！' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-a') } as never, {
      seq: 2,
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await host.settle()

    expect(delivered.map(d => d.resident)).toEqual(['role-a', 'role-b'])
    expect(delivered[1]?.text).toContain('Speaker 2 of 3')
    expect(delivered[1]?.text).toContain('Already spoke earlier in this round: test role A.')
    expect(delivered[1]?.text).toContain('A 在线，准备就绪！')
    expect(delivered[1]?.text).toContain('output ONLY (pass)')

    // Role B outputs (pass) -> NOT posted to timeline, and Role C starts cleanly!
    host.ctx.emit('session/event', { id: SessionId('sess-role-b') } as never, {
      seq: 1,
      type: 'assistant/message',
      data: { message: { id: 'b-pass', content: [{ type: 'text', text: '(pass)' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-b') } as never, {
      seq: 2,
      type: 'turn/end',
      data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await host.settle()

    expect(delivered.map(d => d.resident)).toEqual(['role-a', 'role-b', 'role-c'])
    const timeline = host.domain.query('message', { where: { conv } }, actor).items
    expect(timeline.some(row => row['text'] === '(pass)')).toBe(false)

    // User sends "停止" while role-c is speaking -> clears floorQueue without waking any agent.
    delivered.length = 0
    await host.act(actor, 'sendMessage', { conv, text: '停止' })
    expect(delivered).toEqual([])
    expect(host.domain.get('group', conv as never, actor)?.['floorQueue']).toBeUndefined()
  })

  it('ignores quoted/code @mentions, supports @everyone, and runs collaborative group research sequentially with Lead synthesis', async () => {
    const host = await setup()
    host.resident('role-a', 'test role A')
    host.resident('role-b', 'test role B')
    host.resident('role-c', 'test role C')

    const delivered: Array<{ resident: string; text: string }> = []
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => {
        const rec = message as { readonly content?: readonly { readonly text?: string }[] }
        delivered.push({ resident: id, text: rec.content?.map(part => part.text ?? '').join('\n') ?? '' })
      },
      followup: (message: unknown) => {
        const rec = message as { readonly content?: readonly { readonly text?: string }[] }
        delivered.push({ resident: id, text: rec.content?.map(part => part.text ?? '').join('\n') ?? '' })
      },
    })) as never

    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', {
      name: 'Research Team',
      members: [host.member, 'role-a', 'role-b', 'role-c'],
      lead: 'role-a',
    })
    if (!made.ok) throw new Error('createGroup failed')
    const conv = made.value as string

    // Quoted/code mention of @test role B should NOT trigger role-b when @test role A is mentioned.
    await host.act(actor, 'sendMessage', { conv, text: '@test role A 看下这段 `ping @test role B` 代码' })
    expect(delivered.map(d => d.resident)).toEqual(['role-a'])

    // Collaborative multi-agent prompt runs strictly sequentially (step-1 -> step-2 -> step-3 -> Lead synthesis).
    delivered.length = 0
    await host.act(actor, 'sendMessage', {
      conv,
      text: '@test role A @test role B @test role C 请你们三人协同调研 agent harness 领域的最新进展',
    })
    const groupView = host.domain.get('group', EntityId(conv), actor) as {
      readonly activeWave?: { readonly steps: readonly { readonly status: string; readonly objective: string }[] }
    } | undefined
    const wave = groupView?.activeWave
    expect(wave).toBeDefined()
    expect(wave?.steps).toHaveLength(3)
    expect(wave?.steps.map(s => s.status)).toEqual(['running', 'todo', 'todo'])
    expect(wave?.steps[0]?.objective).not.toContain('核心方案与主要调研结论')
    expect(wave?.steps[1]?.objective).not.toContain('风险评估、边界条件与备选方案')
    expect(wave?.steps[2]?.objective).not.toContain('实施路径、验证要点与依赖梳理')
    expect(delivered.map(d => d.resident)).toEqual(['role-a'])

    // Settle role-a -> role-b runs next and sees role-a's findings in <room_blackboard>!
    host.ctx.emit('session/event', { id: SessionId('sess-role-a') } as never, {
      seq: 10,
      type: 'assistant/message',
      data: { message: { id: 'wa-1', content: [{ type: 'text', text: '官方架构调研：Anthropic 与 OpenAI Harness 演进。' }] } },
    } as never)
    host.ctx.emit('session/event', { id: SessionId('sess-role-a') } as never, {
      seq: 11,
      type: 'turn/end',
      data: { turn: 10, reason: { kind: 'completed' } },
    } as never)
    await host.settle()

    expect(delivered.map(d => d.resident)).toEqual(['role-a', 'role-b'])
    expect(delivered[1]?.text).toContain('官方架构调研：Anthropic 与 OpenAI Harness 演进。')
    expect(delivered[1]?.text).toContain('<floor_control>')

    // stopChannelAgents aborts the active wave cleanly.
    const stopped = await host.act(actor, 'stopChannelAgents', { conv })
    expect(stopped.ok).toBe(true)
    const afterStop = host.domain.get('group', EntityId(conv), actor) as { readonly activeWave?: unknown } | undefined
    expect(afterStop?.activeWave).toBeUndefined()
  })
})
