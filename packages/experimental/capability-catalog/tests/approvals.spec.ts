import { SessionId, type SessionEvent } from '@moonweaveai/cantilune-session'
import { describe, expect, it, vi } from 'vitest'
import { ApprovalLedger, REQUEST_TOOL_NAME } from '../src/index.ts'
import { ENTRY } from './install-support.ts'
import type { InstallPlan } from '../src/index.ts'
import { bindPlanReason, planDigest } from '../src/plan-digest.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

const event = (type: string, data: object) => fakeOf<SessionEvent>({ type, data })
const S1 = SessionId('session-1')
const S2 = SessionId('session-2')
const asked = (id: string, callId: string | undefined, toolName: string = REQUEST_TOOL_NAME) =>
  event('approval/asked', { id, toolName, reason: bindPlanReason('Install diagram-kit', PLAN), ...callId === undefined ? {} : { callId } })
const PLAN: InstallPlan = {
  entry: ENTRY, scope: 'agent', agentId: S1, preset: 'standard', environmentId: undefined, reason: 'draw', changes: [],
}

describe('ApprovalLedger', () => {
  it('keeps allowed decisions per Session and call and ignores other outcomes and unrelated events', () => {
    const ledger = new ApprovalLedger()
    ledger.observe(S1, asked('a', 'c1'))
    ledger.observe(S1, event('approval/decided', { id: 'a', outcome: 'allowed-once', by: 'alice', source: 'inbox' }))
    expect(ledger.approvalOf(S1, 'c1')).toEqual({ requestId: 'a', approver: { kind: 'human', id: 'alice' }, planDigest: planDigest(PLAN) })
    expect(ledger.approvalOf(S2, 'c1')).toBeUndefined()
    ledger.observe(S1, asked('b', 'c2'))
    ledger.observe(S1, event('approval/decided', { id: 'b', outcome: 'rejected' }))
    ledger.observe(S1, asked('n', undefined))
    ledger.observe(S1, event('approval/decided', { id: 'n', outcome: 'allowed-once' }))
    ledger.observe(S1, event('approval/decided', { id: 'unknown', outcome: 'allowed-once' }))
    ledger.observe(S1, event('turn/start', {}))
    ledger.observe(S1, asked('p', 'c3'))
    ledger.observe(S1, event('approval/decided', { id: 'p', outcome: 'allowed-once' }))
    expect(ledger.approvalOf(S1, 'c2')).toBeUndefined()
    expect(ledger.approvalOf(S1, 'c3')).toBeUndefined()
    ledger.forget(S1, 'c1')
    expect(ledger.approvalOf(S1, 'c1')).toBeUndefined()
    ledger.clear()
    expect(ledger.approvalOf(S1, 'c3')).toBeUndefined()
  })

  it('records the approvals of capability_request calls only', () => {
    const ledger = new ApprovalLedger()
    ledger.observe(S1, asked('a', 'c1', 'bash'))
    ledger.observe(S1, event('approval/decided', { id: 'a', outcome: 'allowed-once', by: 'alice', source: 'inbox' }))
    expect(ledger.approvalOf(S1, 'c1')).toBeUndefined()
  })

  it('refuses decisions that a policy, an allowance, the autonomy level, or ACP produced', () => {
    const ledger = new ApprovalLedger()
    for (const source of ['policy', 'allowance', 'autonomy-level', 'acp']) {
      ledger.observe(S1, asked(source, `call-${source}`))
      ledger.observe(S1, event('approval/decided', { id: source, outcome: 'allowed-once', source, ...source === 'allowance' || source === 'acp' ? { by: 'alice' } : {} }))
      expect(ledger.approvalOf(S1, `call-${source}`)).toBeUndefined()
    }
    ledger.observe(S1, asked('acp-origin', 'call-acp-origin'))
    ledger.observe(S1, event('approval/decided', { id: 'acp-origin', outcome: 'allowed-once', source: 'inbox', by: 'alice', origin: 'acp' }))
    expect(ledger.approvalOf(S1, 'call-acp-origin')).toBeUndefined()
  })

  it('does not let a decision of another Session answer the ask of this one', () => {
    const ledger = new ApprovalLedger()
    ledger.observe(S1, asked('a', 'call_1'))
    ledger.observe(S2, event('approval/decided', { id: 'a', outcome: 'allowed-once', by: 'mallory', source: 'inbox' }))
    expect(ledger.approvalOf(S1, 'call_1')).toBeUndefined()
    expect(ledger.approvalOf(S2, 'call_1')).toBeUndefined()
  })

  it('requires the human decision to refer to a recorded plan diff', () => {
    const ledger = new ApprovalLedger()
    ledger.observe(S1, event('approval/asked', { id: 'a', callId: 'c1', toolName: REQUEST_TOOL_NAME }))
    ledger.observe(S1, event('approval/decided', { id: 'a', outcome: 'allowed-once', by: 'alice', source: 'inbox' }))
    expect(ledger.approvalOf(S1, 'c1')).toBeUndefined()
  })

  it('frees a Session\'s entries and releases its fresh-approval marks when its turn ends', () => {
    const ledger = new ApprovalLedger()
    const release = vi.fn()
    const other = vi.fn()
    ledger.observe(S1, asked('a', 'c1'))
    ledger.observe(S1, event('approval/decided', { id: 'a', outcome: 'allowed-once', by: 'alice', source: 'inbox' }))
    ledger.pin(S1, 'c1', PLAN, release)
    ledger.observe(S1, asked('open', 'c2'))
    ledger.observe(S2, asked('elsewhere', 'c9'))
    ledger.pin(S2, 'c1', PLAN, other)
    ledger.observe(S1, event('turn/end', {}))
    expect(release).toHaveBeenCalledOnce()
    expect(other).not.toHaveBeenCalled()
    expect(ledger.approvalOf(S1, 'c1')).toBeUndefined()
    expect(ledger.planOf(S1, 'c1')).toBeUndefined()
    expect(ledger.planOf(S2, 'c1')).toBe(PLAN)
    // The ask that never got a decision left nothing behind to answer a later event with the same id.
    ledger.observe(S1, event('approval/decided', { id: 'open', outcome: 'allowed-once', by: 'alice', source: 'inbox' }))
    expect(ledger.approvalOf(S1, 'c2')).toBeUndefined()
    // Another Session's open ask survives the turn end of this one.
    ledger.observe(S2, event('approval/decided', { id: 'elsewhere', outcome: 'allowed-once', by: 'bob', source: 'inbox' }))
    expect(ledger.approvalOf(S2, 'c9')?.approver.id).toBe('bob')
  })

  it('releases the mark of a call when it is forgotten or pinned again, and of every call when cleared', () => {
    const ledger = new ApprovalLedger()
    const first = vi.fn()
    const second = vi.fn()
    const third = vi.fn()
    ledger.pin(S1, 'c1', PLAN, first)
    ledger.pin(S1, 'c1', PLAN, second)
    expect(first).toHaveBeenCalledOnce()
    ledger.forget(S1, 'c1')
    expect(second).toHaveBeenCalledOnce()
    ledger.pin(S1, 'c2', PLAN, third)
    ledger.pin(S1, 'c3', PLAN)
    ledger.clear()
    expect(third).toHaveBeenCalledOnce()
    expect(ledger.planOf(S1, 'c3')).toBeUndefined()
  })
})
