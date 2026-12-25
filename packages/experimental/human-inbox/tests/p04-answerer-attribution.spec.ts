/** P04 regression tests for human-inbox approval-answerer source attribution and scope forwarding. */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import type { ApprovalDecisionOrigin, ApprovalOutcome, ApprovalRequestEvent } from '@moonweaveai/orsus-user-approval/types'
import { registerApprovalAnswerer } from '../src/approval-answerer.ts'

function makeResident(principal: string) {
  return {
    id: ResidentId('res-1'),
    state: 'active' as const,
    charter: {
      personaPage: { spaceId: 'sp-1', pageId: 'pg-1' },
      escalation: [{ kind: 'human' as const, principal }],
    },
  }
}

describe('P04 approval-answerer attribution and scope forwarding', () => {
  it('records source="inline" (never "inbox") and omits guessed "by" when inline UI wins without sessionOwner', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create(SessionId('p04-inline-win'))
    const agent = { id: session.id, session } as Partial<Agent> as Agent
    const noted: ApprovalDecisionOrigin[] = []
    ctx.provide('approval' as never, {
      noteDecision: (_req: ApprovalRequestEvent, origin: ApprovalDecisionOrigin) => { noted.push(origin) },
      originOf: () => noted.at(-1),
    } as never)

    const settleToolApproval = vi.fn(() => Promise.resolve(undefined))
    registerApprovalAnswerer(
      ctx,
      {
        postToolApproval: vi.fn(() => Promise.resolve({ id: 'item-1' })),
        awaitOutcome: () => new Promise<ApprovalOutcome>(() => {}),
        get: () => undefined,
        settleToolApproval,
      } as never,
      { get: () => makeResident('owner-1') } as never,
      { boundResidentId: () => ResidentId('res-1') },
      { clock: createFakeClock(new Date(1_700_000_000_000)), approvalTtlMinutes: 30, fallbackApprovers: [] },
    )

    const req: ApprovalRequestEvent = { agent, toolName: 'bash', callId: ToolCallId('c1') }
    const result = await ctx.waterfall('approval/request', req, () => Promise.resolve<ApprovalOutcome>('allowed-once'))
    expect(result).toBe('allowed-once')
    expect(noted).toEqual([{ source: 'inline' }])
    expect(settleToolApproval).toHaveBeenCalledWith('item-1', 'allowed-once', 'owner-1')

    // The Host names the person whose connection answers; the Inbox item and the record then carry that person.
    noted.length = 0
    await ctx.waterfall('approval/request', { ...req, callId: ToolCallId('c2') }, () => {
      noted.push({ by: 'yuki', source: 'inline' })
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })
    expect(noted.at(-1)).toEqual({ by: 'yuki', source: 'inline' })
    expect(settleToolApproval).toHaveBeenLastCalledWith('item-1', 'allowed-once', 'yuki')
  })

  it('forwards decided.scope when the Inbox wins', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const session = ctx.sessions.create(SessionId('p04-inbox-win'))
    const agent = { id: session.id, session } as Partial<Agent> as Agent
    const noted: ApprovalDecisionOrigin[] = []
    ctx.provide('approval' as never, {
      noteDecision: (_req: ApprovalRequestEvent, origin: ApprovalDecisionOrigin) => { noted.push(origin) },
      originOf: () => noted.at(-1),
    } as never)

    registerApprovalAnswerer(
      ctx,
      {
        postToolApproval: vi.fn(() => Promise.resolve({ id: 'item-2' })),
        awaitOutcome: () => Promise.resolve<ApprovalOutcome>('allowed-once'),
        get: () => ({ decision: { verdict: 'approved', scope: 'session', by: { kind: 'human', principal: 'owner-2' }, at: 1 } }),
        settleToolApproval: vi.fn(() => Promise.resolve(undefined)),
      } as never,
      { get: () => makeResident('owner-2') } as never,
      { boundResidentId: () => ResidentId('res-1') },
      { clock: createFakeClock(new Date(1_700_000_000_000)), approvalTtlMinutes: 30, fallbackApprovers: [] },
    )

    const req: ApprovalRequestEvent = { agent, toolName: 'bash', callId: ToolCallId('c2') }
    const result = await ctx.waterfall('approval/request', req, () => new Promise<ApprovalOutcome>(() => {}))
    expect(result).toBe('allowed-once')
    expect(noted).toEqual([{ by: 'owner-2', source: 'inbox', scope: 'session' }])
  })
})
