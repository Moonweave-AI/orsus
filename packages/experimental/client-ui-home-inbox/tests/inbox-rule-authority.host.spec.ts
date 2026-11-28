/** Automation rule authority: the rule's authorizer, in the rule page's Space, may decide an automation approval. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { decisionAuthority } from '../src/inbox/authority.ts'

describe('automation rule authority', () => {
  const member = { kind: 'space-member', spaceId: 'space-1', principalId: 'me' } as never
  const item = { id: 'i', kind: 'approval', from: { kind: 'human', principal: 'bob' } } as never

  function context(pageSpace: string, assertPageAction: () => void) {
    const ctx = new Context()
    ctx.provide('spaceRegistry', {
      listMembers: () => [{ principalId: 'me', status: 'active', role: 'member' }],
      getPage: () => ({ spaceId: pageSpace }), assertPageAction,
    } as never)
    ctx.provide('automations', { approvalAuthority: () => ({ authorizer: 'me', scopePage: 'page-1' }) } as never)
    return ctx
  }

  it('refuses approval when the rule page belongs to another Space', async () => {
    const assertPageAction = vi.fn()
    const ctx = context('space-2', assertPageAction)
    expect(decisionAuthority(ctx, item, member)).toEqual({ canApprove: false, canReject: false, limit: 'authorizer' })
    expect(assertPageAction).not.toHaveBeenCalled()
    await ctx.fiber.dispose()
  })

  it('treats a page the member may not write as outside their authority', async () => {
    const ctx = context('space-1', () => {
      throw Object.assign(new Error('denied'), { name: 'SpaceStateError' })
    })
    expect(decisionAuthority(ctx, item, member)).toEqual({ canApprove: false, canReject: false, limit: 'authorizer' })
    await ctx.fiber.dispose()
  })

  it('does not hide an unexpected registry failure as a refusal', async () => {
    const failure = new Error('registry offline')
    const ctx = context('space-1', () => { throw failure })
    expect(() => decisionAuthority(ctx, item, member)).toThrow(failure)
    await ctx.fiber.dispose()
  })
})
