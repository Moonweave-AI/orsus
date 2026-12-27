/** A turn that waits for a person is not a stalled turn: what the turn watchdogs see. */
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId, ChatMessageId } from '@moonweaveai/orsus-experimental-space-chat'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isAwaitingApproval } from '../src/approval-wait.ts'
import type { CommsContext } from '../src/core.ts'
import { createMissionScheduler } from '../src/mission-scheduler.ts'

interface Item {
  state: string
  kind: string
  toolCall?: { sessionId: string }
  from: { kind: string; resident?: string }
}

function comms(items: Item[], members = [{ kind: 'human', principal: 'ada' }]): CommsContext {
  return {
    chat: {
      channel: () => ({ members: [{ kind: 'agent', resident: 'scout' }, ...members] }),
      postMessage: () => Promise.resolve({
        message: { id: ChatMessageId('m-1') },
        deliveries: [{ status: 'delivered', resident: ResidentId('scout'), mode: 'activated', via: 'direct', sessionId: 'sess' }],
      }),
    },
    inbox: { list: () => ({ items }), onChange: () => () => {} },
    residents: { get: (id: string) => ({ id, name: id, state: 'active', charter: { personaPage: { spaceId: 'sp' } } }) },
    registry: { getPrincipal: () => undefined, listMembers: () => [], listSpaces: () => [] },
    revs: { bump: () => 1 },
    workspace: { announce: () => {}, registerAction: () => () => {} },
    limits: { inboxWindow: 10, agentsAtOnce: 3, turnSilenceMs: 180_000, toolSilenceMs: 1_800_000 },
    now: () => 1,
  } as never
}

const asks = (context: Context, c: CommsContext, sessionId = 'sess') => isAwaitingApproval(context, c, 'ch', 'scout', sessionId)

describe('whether a turn waits for a person', () => {
  it('is false for a turn that has no Session yet', () => {
    const c = comms([{ state: 'open', kind: 'approval', toolCall: { sessionId: 'sess' }, from: { kind: 'human' } }])
    expect(isAwaitingApproval(new Context(), c, 'ch', 'scout', undefined)).toBe(false)
  })

  it('is true while the approval service holds a request of the session', () => {
    const ctx = new Context()
    ctx.provide('approval', { listPending: (id: string) => id === 'sess' ? [{}] : [] } as never)
    expect(asks(ctx, comms([]))).toBe(true)
    expect(asks(ctx, comms([]), 'other')).toBe(false)
  })

  it.each([
    ['an approval of this session', { state: 'open', kind: 'approval', toolCall: { sessionId: 'sess' }, from: { kind: 'human' } }, true],
    ['a draft of this session', { state: 'open', kind: 'draft', toolCall: { sessionId: 'sess' }, from: { kind: 'agent', resident: 'scout' } }, true],
    ['a requisition of this session', { state: 'open', kind: 'requisition', toolCall: { sessionId: 'sess' }, from: { kind: 'agent', resident: 'scout' } }, true],
    ['the same agent\'s approval in another session', { state: 'open', kind: 'approval', toolCall: { sessionId: 'elsewhere' }, from: { kind: 'agent', resident: 'scout' } }, false],
    ['a proposal of the agent that holds no tool call', { state: 'open', kind: 'proposal', from: { kind: 'agent', resident: 'scout' } }, false],
    ['a mention, which needs no decision', { state: 'open', kind: 'mention', toolCall: { sessionId: 'sess' }, from: { kind: 'agent', resident: 'scout' } }, false],
    ['a decided approval', { state: 'approved', kind: 'approval', toolCall: { sessionId: 'sess' }, from: { kind: 'agent', resident: 'scout' } }, false],
  ] as const)('reads a member\'s inbox: %s', (_label, item, waiting) => {
    expect(asks(new Context(), comms([item]))).toBe(waiting)
  })

  it('is false for a channel the agent cannot see', () => {
    const c = comms([{ state: 'open', kind: 'approval', toolCall: { sessionId: 'sess' }, from: { kind: 'human' } }])
    c.chat.channel = () => undefined
    expect(asks(new Context(), c)).toBe(false)
  })

  it('counts a request raised by a subagent of the turn', () => {
    const ctx = new Context()
    ctx.provide('sessions', { get: (id: string) => id === 'child' ? { header: { parentSession: 'sess' } } : undefined } as never)
    const open = { state: 'open', kind: 'approval', toolCall: { sessionId: 'child' }, from: { kind: 'agent', resident: 'scout' } }
    expect(asks(ctx, comms([open]))).toBe(true)
  })

  it('looks only at the inboxes of people in the channel', () => {
    const open = { state: 'open', kind: 'approval', toolCall: { sessionId: 'sess' }, from: { kind: 'agent', resident: 'scout' } }
    expect(asks(new Context(), comms([open], []))).toBe(false)
  })
})

describe('the mission turn watchdog', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps waiting while a person has not answered, and otherwise cancels the silent turn', async () => {
    vi.useFakeTimers()
    const items: Item[] = [{ state: 'open', kind: 'approval', toolCall: { sessionId: 'sess' }, from: { kind: 'human' } }]
    const cancel = vi.fn()
    const ctx = new Context()
    ctx.provide('agents', { get: () => ({ status: 'running', cancel }) } as never)
    const scheduler = createMissionScheduler(ctx, comms(items))
    await scheduler.startMission({
      channelId: ChannelId('ch'),
      spaceId: 'sp',
      triggerMessageId: ChatMessageId('msg'),
      userGoal: 'Scout 调研新框架',
      roster: [{ resident: 'scout', name: 'Scout', role: 'Research' }],
      explicitTargets: ['scout'],
      defaultLeadId: 'scout',
    })
    await vi.advanceTimersByTimeAsync(180_000)
    expect(scheduler.blackboard('ch')?.findings).toEqual([])
    expect(cancel).not.toHaveBeenCalled()
    items.length = 0
    await vi.advanceTimersByTimeAsync(360_000)
    expect(scheduler.blackboard('ch')?.findings[0]?.summary).toBe('(turn timed out)')
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' })
    scheduler.dispose()
  })
})
