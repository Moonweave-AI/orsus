/** P04 regression tests for payload-mutation invalidation and concurrent single-consumption CAS in user-approval. */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import ApprovalService, { computeTargetFingerprint, type ApprovalOutcome, type ApprovalDecisionOrigin } from '../src/index.ts'

describe('P04 payload fingerprint and single-consumption CAS', () => {
  it('computes key-order-invariant digests that change on any recipient, attachment, amount, target, account, or file mutation', () => {
    const base = computeTargetFingerprint('mail_send', {
      to: 'alice@example.com',
      amount: 100,
      attachment: 'invoice-1.pdf',
      account: 'acct-a',
      target: 'prod',
      file: '/work/a.txt',
    })
    const reordered = computeTargetFingerprint('mail_send', {
      file: '/work/a.txt',
      target: 'prod',
      account: 'acct-a',
      attachment: 'invoice-1.pdf',
      amount: 100,
      to: 'alice@example.com',
    })
    expect(reordered).toBe(base)
    expect(computeTargetFingerprint('mail_send', { to: 'evil@example.com', amount: 100, attachment: 'invoice-1.pdf', account: 'acct-a', target: 'prod', file: '/work/a.txt' })).not.toBe(base)
    expect(computeTargetFingerprint('mail_send', { to: 'alice@example.com', amount: 999, attachment: 'invoice-1.pdf', account: 'acct-a', target: 'prod', file: '/work/a.txt' })).not.toBe(base)
    expect(computeTargetFingerprint('mail_send', { to: 'alice@example.com', amount: 100, attachment: 'secret.pem', account: 'acct-a', target: 'prod', file: '/work/a.txt' })).not.toBe(base)
    expect(computeTargetFingerprint('mail_send', { to: 'alice@example.com', amount: 100, attachment: 'invoice-1.pdf', account: 'acct-b', target: 'prod', file: '/work/a.txt' })).not.toBe(base)
    expect(computeTargetFingerprint('mail_send', { to: 'alice@example.com', amount: 100, attachment: 'invoice-1.pdf', account: 'acct-a', target: 'staging', file: '/work/a.txt' })).not.toBe(base)
    expect(computeTargetFingerprint('mail_send', { to: 'alice@example.com', amount: 100, attachment: 'invoice-1.pdf', account: 'acct-a', target: 'prod', file: '/work/b.txt' })).not.toBe(base)
  })

  it('cancels and refuses approval when expected targetFingerprint or policyRevision no longer matches', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    const session = ctx.sessions.create(SessionId('p04-fp'))
    session.append('turn/start', { turn: 1 })
    const agent = { id: session.id, session, inject: vi.fn() } as Partial<Agent> as Agent
    ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))

    const fp = computeTargetFingerprint('mail_send', { to: 'alice@example.com' })
    const pending1 = ctx.approval.request({
      agent,
      toolName: 'mail_send',
      callId: ToolCallId('c1'),
      targetFingerprint: fp,
      policyRevision: 3,
    })
    const id1 = ctx.approval.listPending(session.id)[0]!.requestId
    expect(ctx.approval.resolvePending(
      id1,
      'allowed-once',
      { by: 'owner', source: 'inline' },
      undefined,
      { targetFingerprint: computeTargetFingerprint('mail_send', { to: 'mallory@evil.com' }) },
    )).toBe(false)
    await expect(pending1).resolves.toBe('cancelled')

    const pending2 = ctx.approval.request({
      agent,
      toolName: 'mail_send',
      callId: ToolCallId('c2'),
      targetFingerprint: fp,
      policyRevision: 3,
    })
    const id2 = ctx.approval.listPending(session.id)[0]!.requestId
    expect(ctx.approval.resolvePending(
      id2,
      'allowed-once',
      { by: 'owner', source: 'inline' },
      undefined,
      { policyRevision: 4 },
    )).toBe(false)
    await expect(pending2).resolves.toBe('cancelled')
  })

  it('settles strictly once under concurrent double-click resolution attempts', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    const session = ctx.sessions.create(SessionId('p04-cas'))
    session.append('turn/start', { turn: 1 })
    const agent = { id: session.id, session, inject: vi.fn() } as Partial<Agent> as Agent
    ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))

    const pending = ctx.approval.request({ agent, toolName: 'deploy', callId: ToolCallId('c3') })
    const requestId = ctx.approval.listPending(session.id)[0]!.requestId
    const originA: ApprovalDecisionOrigin = { by: 'alice', source: 'inline' }
    const originB: ApprovalDecisionOrigin = { by: 'bob', source: 'inbox' }

    const first = ctx.approval.resolvePending(requestId, 'allowed-once', originA)
    const second = ctx.approval.resolvePending(requestId, 'rejected', originB)
    expect(first).toBe(true)
    expect(second).toBe(false)
    await expect(pending).resolves.toBe('allowed-once')
    expect(ctx.approval.listPending(session.id)).toEqual([])
  })
})
