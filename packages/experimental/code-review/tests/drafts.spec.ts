/** Private review Session admission, first-turn filtering and permission revocation. */
import { Context } from '@moonweaveai/cordis'
import { remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { sessionStarter } from '../src/ask.ts'
import { CodeReviewController } from '../src/controller.ts'
import { ReviewDrafts } from '../src/drafts.ts'
import type { CodeReviewService } from '../src/types.ts'

const signal = new AbortController().signal
const key = { provider: 'gh', repository: 'team/repo', number: '3' }

function setup() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const state = { principal: 'ada', space: 'team', active: true, connected: true, visible: true, head: 'abc' }
  const session = { id: 'created' }
  const emit = (type: string, data: object) => {
    ctx.emit('session/event', session as never, { type, data } as never)
  }
  const detail = vi.fn(async () => ({ item: { key, head: state.head } }))
  const service: CodeReviewService = { detail, source: () => ({}) } as never
  const create = vi.fn(async () => ({ sessionId: session.id, created: true }))
  const prompt = vi.fn(async (input: { requestId: string; content: { text: string }[] }) => {
    emit('turn/start', { turn: 1 })
    emit('user/message', { source: { kind: 'user', rpcId: input.requestId } })
    return { accepted: true }
  })
  ctx.provide('invocation', { peer: {} } as never)
  ctx.provide('verifiedSpaceMember', (() => ({ principalId: state.principal, spaceId: state.space })) as never)
  ctx.provide('agents', { get: (id: string) => id === session.id ? { session } : undefined } as never)
  ctx.provide('sessionController', { forWork: create, prompt } as never)
  ctx.provide('spaceRoot', {
    noteSessionStarter: vi.fn(), starterOfSession: () => 'ada', spaceOfSession: () => 'team',
  } as never)
  ctx.provide('spaceRegistry', {
    listMembers: () => state.active ? [{ principalId: 'ada', role: 'member', status: 'active' }] : [],
  } as never)
  ctx.provide('integrations', {
    connections: () => [{ id: 'gh', spaceId: 'team', status: state.connected ? 'ready' : 'signed-out' }],
  } as never)
  ctx.provide('orsusAccount' as never, { sessionVisibleIds: async () => new Set(state.visible ? [session.id] : []) } as never)
  const drafts = new ReviewDrafts(ctx, service, 10_000)
  const controller = new CodeReviewController(ctx, {
    service, askAgent: sessionStarter(ctx, service, {} as never, () => [], drafts),
    reviewDraft: (actor, request, stop) => drafts.read(actor, request, stop),
  })
  const start = (head = 'abc') => controller.askAgent({ key, head, intent: 'review' }, signal)
  const poll = (sessionId = session.id, number = key.number) => controller.reviewDraft({ key: { ...key, number }, sessionId }, signal)
  const read = (error = false) => {
    emit('tool/call', { turn: 1, callId: 'tool', name: 'review_read', arguments: JSON.stringify(key) })
    emit('tool/result', {
      turn: 1, message: { toolCallId: 'tool', isError: error, content: [{ type: 'text', text: 'private output' }] },
    })
  }
  const reply = (text: string, interrupted = false) => {
    emit('assistant/message', { turn: 1, interrupted, message: { content: [{ type: 'thinking', text: 'private' }, { type: 'text', text }] } })
  }
  const finish = (kind = 'completed') => { emit('turn/end', { turn: 1, reason: { kind } }) }
  return { state, detail, start, poll, emit, create, prompt, read, reply, finish }
}

describe('private review draft', () => {
  it('checks the head before starting and only exposes the completed answer for the original review', async () => {
    const t = setup()
    await expect(t.start('old')).rejects.toSatisfy((error: unknown) => remoteErrorOf(error)?.code === 'code-review/head-moved')
    expect(t.create).not.toHaveBeenCalled()
    await t.start()
    expect(t.prompt.mock.calls[0]?.[0].content[0]?.text).toContain('review_read')
    t.read()
    t.reply('Final')
    expect(await t.poll()).toEqual({ sessionId: 'created', state: 'running', head: 'abc' })
    expect(t.detail).toHaveBeenCalledTimes(2)
    t.finish()
    t.emit('turn/start', { turn: 2 })
    t.reply('unrelated')
    expect(await t.poll()).toEqual({ state: 'ready', sessionId: 'created', head: 'abc', body: 'Final' })
    await expect(t.poll('other')).rejects.toThrow()
    await expect(t.poll('created', '8')).rejects.toThrow()
    t.state.head = 'def'
    await expect(t.poll()).rejects.toSatisfy((error: unknown) => remoteErrorOf(error)?.code === 'code-review/head-moved')
  })

  it.each(['active', 'visible', 'connected'] as const)('rejects a revoked %s check after completion', async (field) => {
    const t = setup()
    await t.start()
    t.read()
    t.reply('Private')
    t.finish()
    t.state[field] = false
    await expect(t.poll()).rejects.toThrow()
  })

  it('rejects a different principal and Space', async () => {
    const t = setup()
    await t.start()
    t.state.principal = 'bob'
    await expect(t.poll()).rejects.toThrow()
    t.state.principal = 'ada'
    t.state.space = 'other'
    await expect(t.poll()).rejects.toThrow()
  })

  it.each(['failed read', 'interrupted', 'error', 'steer'])('withholds incomplete output after %s', async (failure) => {
    const t = setup()
    await t.start()
    t.read(failure === 'failed read')
    if (failure === 'steer') t.emit('user/message', { source: { kind: 'user', rpcId: 'other' } })
    t.reply('Incomplete', failure === 'interrupted')
    t.finish(failure === 'error' ? 'error' : 'completed')
    expect(await t.poll()).toEqual({ sessionId: 'created', state: 'failed', head: 'abc' })
  })

  it('starts a new review draft on a continued or restored work Session after the previous turn settles', async () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const state = { head: 'abc', turn: 0, live: true }
    const session = { id: 'work-1' }
    const emit = (type: string, data: object) => {
      ctx.emit('session/event', session as never, { type, data } as never)
    }
    const service: CodeReviewService = {
      detail: vi.fn(async () => ({ item: { key, head: state.head } })),
      source: () => ({}),
    } as never
    let created = true
    const resolveAgent = vi.fn(async () => {
      state.live = true
      return { agent: { session, status: 'idle' } }
    })
    ctx.provide('invocation', { peer: {} } as never)
    ctx.provide('verifiedSpaceMember', (() => ({ principalId: 'ada', spaceId: 'team' })) as never)
    ctx.provide('agents', {
      get: (id: string) => id === session.id && state.live ? { session, status: 'idle' } : undefined,
    } as never)
    ctx.provide('sessionController', {
      forWork: vi.fn(async () => {
        const result = { sessionId: session.id, created }
        created = false
        return result
      }),
      resolveAgent,
      prompt: vi.fn(async (input: { requestId: string }) => {
        state.turn += 1
        emit('turn/start', { turn: state.turn })
        emit('user/message', { source: { kind: 'user', rpcId: input.requestId } })
        return { accepted: true }
      }),
    } as never)
    ctx.provide('spaceRoot', {
      noteSessionStarter: vi.fn(), starterOfSession: () => 'ada', spaceOfSession: () => 'team',
    } as never)
    ctx.provide('spaceRegistry', {
      listMembers: () => [{ principalId: 'ada', role: 'member', status: 'active' }],
    } as never)
    ctx.provide('integrations', {
      connections: () => [{ id: 'gh', spaceId: 'team', status: 'ready' }],
    } as never)
    const drafts = new ReviewDrafts(ctx, service, 10_000)
    const controller = new CodeReviewController(ctx, {
      service, askAgent: sessionStarter(ctx, service, {} as never, () => [], drafts),
      reviewDraft: (actor, request, stop) => drafts.read(actor, request, stop),
    })

    await controller.askAgent({ key, head: 'abc', intent: 'review' }, signal)
    // Concurrent start while the first review turn is still running is refused.
    await expect(controller.askAgent({ key, head: 'abc', intent: 'review' }, signal)).rejects.toThrow()
    emit('tool/call', { turn: 1, callId: 't1', name: 'review_read', arguments: JSON.stringify(key) })
    emit('tool/result', { turn: 1, message: { toolCallId: 't1', isError: false, content: [] } })
    emit('assistant/message', { turn: 1, interrupted: false, message: { content: [{ type: 'text', text: 'First draft' }] } })
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(await controller.reviewDraft({ key, sessionId: session.id }, signal)).toEqual({
      state: 'ready', sessionId: 'work-1', head: 'abc', body: 'First draft',
    })

    // Simulate Host idle eviction and a new commit on the PR.
    state.live = false
    state.head = 'def'
    await controller.askAgent({ key, head: 'def', intent: 'review' }, signal)
    expect(resolveAgent).toHaveBeenCalledWith('work-1')
    emit('tool/call', { turn: 2, callId: 't2', name: 'review_read', arguments: JSON.stringify(key) })
    emit('tool/result', { turn: 2, message: { toolCallId: 't2', isError: false, content: [] } })
    emit('assistant/message', { turn: 2, interrupted: false, message: { content: [{ type: 'text', text: 'Second draft' }] } })
    emit('turn/end', { turn: 2, reason: { kind: 'completed' } })
    expect(await controller.reviewDraft({ key, sessionId: session.id }, signal)).toEqual({
      state: 'ready', sessionId: 'work-1', head: 'def', body: 'Second draft',
    })
  })
})
