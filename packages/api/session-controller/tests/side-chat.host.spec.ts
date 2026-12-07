/** Session excerpt, side chat, and activity projection over live Sessions. */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/cantilune-agent-loop-testkit'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { SessionEvent, SessionId } from '@moonweaveai/cantilune-session'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { createSessionTestController } from './test-remote.ts'
import { sessionActivityProjectionDefinition } from '../src/activity-projection.ts'
import { SESSION_EXCERPT_MAX_CHARACTERS, type SideChatId } from '../src/types.ts'

const sid = (id: string): SessionId => id as SessionId
const prompt = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const signal = (): AbortSignal => new AbortController().signal

async function composed(script: ReturnType<typeof textResponse>[], maxSideChats?: number) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  ctx.llm.registerAdapter(['mock'], new MockAdapter(script))
  ctx.provide('workspaceRegistry', { list: () => [], archivedSessionIds: [] } as never)
  const controller = createSessionTestController(ctx, {
    defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }),
    cwd: '/tmp',
    ...maxSideChats === undefined ? {} : { maxSideChats },
  })
  return { ctx, harness, controller }
}

describe('Session excerpt', () => {
  it('returns the newest visible messages, cut and without injected input', async () => {
    const { ctx, harness, controller } = await composed([textResponse('first answer'), textResponse('x'.repeat(SESSION_EXCERPT_MAX_CHARACTERS + 5))])
    try {
      const agent = await harness.create(sid('source'), { provider: 'mock', model: 'mock' })
      agent.followup(prompt('first question'))
      await agent.whenIdle()
      agent.followup(prompt('second question'))
      await agent.whenIdle()
      agent.session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'injected context' }], source: { kind: 'runtime-context' } as never,
      }), { surfaceOp: 'append' })

      const all = await controller.excerpt({ sessionId: sid('source') }, signal())
      expect(all.messages.map(message => [message.role, message.text.slice(0, 15)])).toEqual([
        ['user', 'first question'],
        ['assistant', 'first answer'],
        ['user', 'second question'],
        ['assistant', 'xxxxxxxxxxxxxxx'],
      ])
      expect(all.messages.at(-1)).toMatchObject({ truncated: true })
      expect(all.messages.at(-1)?.text).toHaveLength(SESSION_EXCERPT_MAX_CHARACTERS)
      expect(all.messages[0]).toMatchObject({ truncated: false })
      const newest = await controller.excerpt({ sessionId: sid('source'), maxMessages: 1 }, signal())
      expect(newest.messages).toHaveLength(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('skips messages without text', async () => {
    const { ctx, harness, controller } = await composed([textResponse('')])
    try {
      const agent = await harness.create(sid('source'), { provider: 'mock', model: 'mock' })
      agent.followup(prompt('question'))
      await agent.whenIdle()
      const { messages } = await controller.excerpt({ sessionId: sid('source') }, signal())
      expect(messages.map(message => message.role)).toEqual(['user'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('rejects an out-of-range budget and an unknown Session', async () => {
    const { ctx, controller } = await composed([])
    try {
      for (const maxMessages of [0, 21, 1.5]) {
        await expect(controller.excerpt({ sessionId: sid('x'), maxMessages }, signal()))
          .rejects.toMatchObject({ code: 'gateway/bad-request' })
      }
      await expect(controller.excerpt({ sessionId: sid('missing') }, signal()))
        .rejects.toMatchObject({ code: 'session/not-found' })
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('Session query failures', () => {
  it('pass through unrelated read errors', async () => {
    const { ctx, controller } = await composed([])
    try {
      vi.spyOn(ctx.sessionQuery, 'observeSession').mockRejectedValue(new Error('disk failure'))
      await expect(controller.excerpt({ sessionId: sid('x') }, signal())).rejects.toThrow('disk failure')
      await expect(controller.sideChat({ sessionId: sid('x'), text: 'hi' }, signal())).rejects.toThrow('disk failure')
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

describe('Session side chat', () => {
  it('answers from a tool-less in-memory fork, continues, stays hidden, and leaves the parent unchanged', async () => {
    const { ctx, harness, controller } = await composed([textResponse('main reply'), textResponse('side one'), textResponse('side two')])
    try {
      const announced: string[] = []
      ctx.on('api-session/added' as never, ((summary: { sessionId: string }) => { announced.push(summary.sessionId) }) as never)
      const parent = await harness.create(sid('parent'), { provider: 'mock', model: 'mock' })
      parent.followup(prompt('main question'))
      await parent.whenIdle()
      const before = parent.session.snapshotEvents().length

      const first = await controller.sideChat({ sessionId: sid('parent'), text: 'quick aside' }, signal())
      expect(first.reply).toBe('side one')
      expect(first.sideChatId).toMatch(/^side-chat-/)
      const second = await controller.sideChat({ sessionId: sid('parent'), sideChatId: first.sideChatId, text: 'and again' }, signal())
      expect(second).toEqual({ sideChatId: first.sideChatId, reply: 'side two' })

      const child = ctx.agents.get(sid(first.sideChatId))
      const childTypes = child?.session.snapshotEvents().map((event: SessionEvent) => event.type) ?? []
      expect(childTypes.filter(type => type === 'user/message')).toHaveLength(3)
      expect(child?.session.header).toMatchObject({ parentSession: 'parent', isSeeded: true })
      expect(parent.session.snapshotEvents()).toHaveLength(before)
      expect(announced).not.toContain(first.sideChatId)
      const listed = await controller.list({}, signal())
      expect(listed.items.map(item => item.sessionId)).not.toContain(first.sideChatId)

      await controller.closeSideChat({ sideChatId: first.sideChatId })
      expect(ctx.agents.get(sid(first.sideChatId))).toBeUndefined()
      await controller.closeSideChat({ sideChatId: first.sideChatId })
      await expect(controller.sideChat({ sessionId: sid('parent'), sideChatId: first.sideChatId, text: 'late' }, signal()))
        .rejects.toMatchObject({ code: 'session/side-chat-not-found' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('refuses blank text, an unknown Session, a Session without a completed turn, a foreign side chat, and the open limit', async () => {
    const { ctx, harness, controller } = await composed([textResponse('main reply'), textResponse('side')], 1)
    try {
      const parent = await harness.create(sid('parent'), { provider: 'mock', model: 'mock' })
      await expect(controller.sideChat({ sessionId: sid('parent'), text: '  ' }, signal()))
        .rejects.toMatchObject({ code: 'gateway/bad-request' })
      await expect(controller.sideChat({ sessionId: sid('missing'), text: 'hi' }, signal()))
        .rejects.toMatchObject({ code: 'session/not-found' })
      await expect(controller.sideChat({ sessionId: sid('parent'), text: 'hi' }, signal()))
        .rejects.toMatchObject({ code: 'session/fork-unavailable' })
      parent.followup(prompt('main question'))
      await parent.whenIdle()
      const open = await controller.sideChat({ sessionId: sid('parent'), text: 'hi' }, signal())
      await expect(controller.sideChat({ sessionId: sid('parent'), text: 'second chat' }, signal()))
        .rejects.toMatchObject({ code: 'gateway/bad-request' })
      await expect(controller.sideChat({ sessionId: sid('other'), sideChatId: open.sideChatId, text: 'hi' }, signal()))
        .rejects.toMatchObject({ code: 'session/side-chat-not-found' })
      await expect(controller.sideChat({ sessionId: sid('parent'), sideChatId: 'nope' as SideChatId, text: 'hi' }, signal()))
        .rejects.toMatchObject({ code: 'session/side-chat-not-found' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('reports a failed or empty side chat turn and honors a denied fork', async () => {
    const { ctx, harness, controller } = await composed([textResponse('main reply'), textResponse('')])
    try {
      const parent = await harness.create(sid('parent'), { provider: 'mock', model: 'mock' })
      parent.followup(prompt('main question'))
      await parent.whenIdle()
      await expect(controller.sideChat({ sessionId: sid('parent'), text: 'empty' }, signal()))
        .rejects.toMatchObject({ code: 'session/side-chat-failed', details: { reason: 'no-answer' } })
      const open = ctx.agents.list().find(agent => agent.id.startsWith('side-chat-'))
      expect(open).toBeDefined()
      await expect(controller.sideChat({ sessionId: sid('parent'), sideChatId: (open?.id ?? '') as SideChatId, text: 'exhausted script' }, signal()))
        .rejects.toMatchObject({ code: 'session/side-chat-failed' })
      ctx.sessions.registerUsePolicy(({ operation }) => operation === 'fork' ? 'No forks.' : undefined)
      await expect(controller.sideChat({ sessionId: sid('parent'), text: 'denied' }, signal()))
        .rejects.toMatchObject({ code: 'session/not-found' })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('discards open side chats when the controller stops', async () => {
    const { ctx, harness, controller } = await composed([textResponse('main reply'), textResponse('side')])
    const parent = await harness.create(sid('parent'), { provider: 'mock', model: 'mock' })
    parent.followup(prompt('main question'))
    await parent.whenIdle()
    const removed: string[] = []
    ctx.on('api-session/removed' as never, ((sessionId: string) => { removed.push(sessionId) }) as never)
    // A teardown notice that arrives while the side chat is still being created must stay hidden too.
    ctx.on('session/created', (session) => {
      if (session.id.startsWith('side-chat-')) ctx.emit('session/disposed', session)
    })
    const open = await controller.sideChat({ sessionId: sid('parent'), text: 'hi' }, signal())
    const { agents } = ctx
    expect(agents.get(sid(open.sideChatId))).toBeDefined()
    await ctx.fiber.dispose()
    expect(agents.get(sid(open.sideChatId))).toBeUndefined()
    expect(removed).not.toContain(open.sideChatId)
  })
})

describe('sessionActivity projection', () => {
  const definition = sessionActivityProjectionDefinition
  const fold = (events: readonly { type: string; data: unknown }[]) => events.reduce<ReturnType<typeof definition.init>>(
    (state, event) => definition.apply(state, event as SessionEvent),
    definition.init(),
  )
  const view = (state: ReturnType<typeof definition.init>) => definition.wire.view(state)

  it('derives idle, working and needs-approval from the log', () => {
    expect(view(fold([]))).toEqual({ state: 'idle', openApprovals: 0 })
    const working = fold([{ type: 'turn/start', data: { turn: 1 } }])
    expect(view(working)).toEqual({ state: 'working', openApprovals: 0 })
    const asked = fold([
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'approval/asked', data: { id: 'a', toolName: 'bash' } },
      { type: 'approval/asked', data: { id: 'a', toolName: 'bash' } },
      { type: 'approval/asked', data: { id: 'b', toolName: 'bash' } },
    ])
    expect(view(asked)).toEqual({ state: 'needs-approval', openApprovals: 2 })
    const answered = [asked].map(state => definition.apply(state, { type: 'approval/decided', data: { id: 'a', outcome: 'allowed-once' } } as SessionEvent))[0]!
    expect(view(answered)).toEqual({ state: 'needs-approval', openApprovals: 1 })
    expect(definition.apply(answered, { type: 'approval/decided', data: { id: 'zzz', outcome: 'rejected' } } as SessionEvent)).toBe(answered)
    expect(view(fold([
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'approval/asked', data: { id: 'a', toolName: 'bash' } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } },
    ]))).toEqual({ state: 'idle', openApprovals: 0 })
    expect(definition.apply(working, { type: 'user/message', data: {} } as SessionEvent)).toBe(working)
  })
})
