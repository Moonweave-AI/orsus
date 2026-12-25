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

function comms(items: Item[], waiting: { agentId: string; phase: string }[] = [], members = [{ kind: 'human', principal: 'ada' }]): CommsContext {
  return {
    liveActivities: () => waiting,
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
    limits: { inboxWindow: 10 },
    now: () => 1,
  } as never
}

const asks = (context: Context, c: CommsContext, sessionId = 'sess') => isAwaitingApproval(context, c, 'ch', 'scout', sessionId)

describe('whether a turn waits for a person', () => {
  it('is true while the channel shows the agent waiting for approval', () => {
    expect(isAwaitingApproval(new Context(), comms([], [{ agentId: 'scout', phase: 'waiting-approval' }]), 'ch', 'scout', undefined)).toBe(true)
    expect(isAwaitingApproval(new Context(), comms([], [{ agentId: 'maker', phase: 'waiting-approval' }]), 'ch', 'scout', undefined)).toBe(false)
  })

  it('is true while the approval service holds a request of the session', () => {
    const ctx = new Context()
    ctx.provide('approval', { listPending: (id: string) => id === 'sess' ? [{}] : [] } as never)
    expect(asks(ctx, comms([]))).toBe(true)
    expect(asks(ctx, comms([]), 'other')).toBe(false)
  })

  it.each([
    ['an approval of this session', { state: 'open', kind: 'approval', toolCall: { sessionId: 'sess' }, from: { kind: 'human' } }, true],
    ['a draft from the agent', { state: 'open', kind: 'draft', from: { kind: 'agent', resident: 'scout' } }, true],
    ['a proposal from the agent', { state: 'open', kind: 'proposal', from: { kind: 'agent', resident: 'scout' } }, true],
    ['a requisition from the agent', { state: 'open', kind: 'requisition', from: { kind: 'agent', resident: 'scout' } }, true],
    ['another agent\'s approval', { state: 'open', kind: 'approval', from: { kind: 'agent', resident: 'maker' } }, false],
    ['a question that needs no decision', { state: 'open', kind: 'mention', from: { kind: 'agent', resident: 'scout' } }, false],
    ['a decided approval', { state: 'approved', kind: 'approval', from: { kind: 'agent', resident: 'scout' } }, false],
  ] as const)('reads a member\'s inbox: %s', (_label, item, waiting) => {
    expect(asks(new Context(), comms([item]))).toBe(waiting)
  })

  it('is false for a channel the agent cannot see', () => {
    const c = comms([{ state: 'open', kind: 'approval', toolCall: { sessionId: 'sess' }, from: { kind: 'human' } }])
    c.chat.channel = () => undefined
    expect(asks(new Context(), c)).toBe(false)
  })

  it('looks only at the inboxes of people in the channel', () => {
    const open = { state: 'open', kind: 'approval', from: { kind: 'agent', resident: 'scout' } }
    expect(asks(new Context(), comms([open], [], []))).toBe(false)
  })
})

describe('the mission turn watchdog', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps waiting while a person has not answered, and times the turn out otherwise', async () => {
    vi.useFakeTimers()
    const waiting = [{ agentId: 'scout', phase: 'waiting-approval' }]
    const scheduler = createMissionScheduler(new Context(), comms([], waiting))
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
    waiting.length = 0
    await vi.advanceTimersByTimeAsync(180_000)
    expect(scheduler.blackboard('ch')?.findings[0]?.summary).toBe('(turn timed out)')
    scheduler.dispose()
  })
})
