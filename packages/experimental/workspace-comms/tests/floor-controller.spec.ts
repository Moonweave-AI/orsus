/**
 * Grok Bot / OpenMausBot sequential floor controller, quote/code-safe parsing,
 * `(pass)` suppression, `stop` cancellation, RoomPostBudget anti-loop rules,
 * and sequential collaborative waves with Lead synthesis.
 */

import { describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { EntityId } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { SessionId } from '@moonweaveai/cantilune-session/types'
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

  it('enforces RoomPostBudget duplicate suppression, 3-bounce pair cap, coordinator synthesis return, and 2nd-loop breaking', () => {
    const budget = new RoomPostBudget()
    expect(budget.canPostReply('a', 'Hello world', 1000)).toBe(true)
    expect(budget.canPostReply('a', '  hello   world ', 5000)).toBe(false)
    expect(budget.canPostReply('a', 'hello world', 65_000)).toBe(true)

    // Allow A -> B -> A -> B (MAX_PAIR_EXCHANGES = 3), then block 4th bounce B -> A.
    expect(budget.filterPeerHandoffs('a', ['b'])).toEqual(['b'])
    budget.recordSpeaker('a')
    expect(budget.filterPeerHandoffs('b', ['a'])).toEqual(['a'])
    budget.recordSpeaker('b')
    expect(budget.filterPeerHandoffs('a', ['b'])).toEqual(['b'])
    budget.recordSpeaker('a')
    expect(budget.filterPeerHandoffs('b', ['a'])).toEqual([])

    // Reset on human turn and verify coordinator synthesis return C -> A -> B -> C is allowed ONCE,
    // while a 2nd full loop or repeated directed edge >= 2 is blocked.
    budget.onHumanTurn()
    budget.recordSpeaker('c')
    expect(budget.filterPeerHandoffs('c', ['a'])).toEqual(['a'])
    budget.recordSpeaker('a')
    expect(budget.filterPeerHandoffs('a', ['b'])).toEqual(['b'])
    budget.recordSpeaker('b')
    expect(budget.closesRing('b', 'c')).toBe(false)
    expect(budget.filterPeerHandoffs('b', ['c'])).toEqual(['c'])
    budget.recordSpeaker('c')

    // Starting a 2nd loop C -> A after C -> A -> B -> C is blocked, while a fresh specialist C -> D is allowed.
    expect(budget.closesRing('c', 'a')).toBe(true)
    expect(budget.filterPeerHandoffs('c', ['a'])).toEqual([])
    expect(budget.closesRing('c', 'd')).toBe(false)
    expect(budget.filterPeerHandoffs('c', ['d'])).toEqual(['d'])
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

    // Multi-agent @mentions run sequentially through floorController (no hidden missionScheduler hijack).
    delivered.length = 0
    await host.act(actor, 'sendMessage', {
      conv,
      text: '@test role A @test role B @test role C 请你们三人协同调研 agent harness 领域的最新进展',
    })
    const groupView = host.domain.get('group', EntityId(conv), actor) as {
      readonly floorQueue?: {
        readonly speaking?: string
        readonly position: number
        readonly total: number
        readonly waiting: readonly string[]
      }
    } | undefined
    expect(groupView?.floorQueue).toEqual({
      speaking: 'role-a',
      position: 1,
      total: 3,
      waiting: ['role-b', 'role-c'],
    })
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

    // stopChannelAgents aborts the active floor queue cleanly.
    const stopped = await host.act(actor, 'stopChannelAgents', { conv })
    expect(stopped.ok).toBe(true)
    const afterStop = host.domain.get('group', EntityId(conv), actor) as { readonly floorQueue?: unknown } | undefined
    expect(afterStop?.floorQueue).toBeUndefined()
  })

  it('re-arms floor watchdog without evicting active speaker while waiting for approval or making tool progress', async () => {
    vi.useFakeTimers()
    try {
      const host = await setup()
      host.resident('role-a', 'test role A')
      host.resident('role-b', 'test role B')
      const delivered: string[] = []
      host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
        id: SessionId(`sess-${id}`),
        status: 'idle',
        cancel: () => {},
        steer: () => { delivered.push(id) },
        followup: () => { delivered.push(id) },
      })) as never

      const actor = host.human(host.owner)
      const made = await host.act(actor, 'createGroup', {
        name: 'Approval Floor Room',
        members: [host.member, 'role-a', 'role-b'],
        lead: 'role-a',
      })
      if (!made.ok) throw new Error('createGroup failed')
      const conv = made.value as string

      await host.act(actor, 'sendMessage', { conv, text: '@test role A @test role B check deployment' })
      expect(delivered).toEqual(['role-a'])

      // Post an open approval for role-a's session so role-a enters waiting-approval.
      const item = await host.inbox.post({
        kind: 'approval',
        from: { kind: 'agent', resident: ResidentId('role-a') },
        to: [host.owner],
        title: 'Approve command',
        body: 'run command',
        toolCall: { sessionId: SessionId('sess-role-a'), callId: 'call-w' as never, toolName: 'bash', arguments: '{}' },
      })

      // Advancing past 180s watchdog must NOT evict role-a while approval is open!
      vi.advanceTimersByTime(190_000)
      await Promise.resolve()
      expect(delivered).toEqual(['role-a'])
      expect(host.domain.get('group', EntityId(conv), actor)?.['floorQueue']).toMatchObject({ speaking: 'role-a' })

      // Approve and emit tool/start progress after 150s -> watchdog refreshes and does NOT evict at 200s!
      await host.inbox.decide(item.id, 'approved', { kind: 'human', principal: host.owner })
      vi.advanceTimersByTime(150_000)
      host.ctx.emit('session/event', { id: SessionId('sess-role-a') } as never, {
        seq: 20,
        type: 'tool/start',
        data: { name: 'web_search' },
      } as never)
      vi.advanceTimersByTime(100_000)
      await Promise.resolve()
      expect(delivered).toEqual(['role-a'])

      // Once truly stalled with no approval and no progress for 180s, watchdog advances to role-b.
      vi.advanceTimersByTime(185_000)
      await Promise.resolve()
      expect(delivered).toEqual(['role-a', 'role-b'])
    } finally {
      vi.useRealTimers()
    }
  })
})
