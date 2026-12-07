import { describe, expect, it } from 'vitest'
import { agentEvents } from '@moonweaveai/cantilune-agent'
import { mountAgentLoopTestHarness } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { Session, SessionId } from '@moonweaveai/cantilune-session'
import { BudgetAccountId, budgetAccountDomainSpec, BudgetServiceImpl, budgetEntryDomainSpec } from '../src/index.ts'
import { mountBudget, openLedger, stop } from './harness.ts'

const id = BudgetAccountId('account-1')
const input = { id, owner: { kind: 'resident', ref: 'resident-1' } as const, daily: 100, monthly: 1000, breakerRate: 50 }

describe('budget account closure', () => {
  it('refuses new spending admission while retaining id, limits, and delayed usage through close and reopen', async () => {
    const h = await openLedger()
    try {
      await h.service.createAccount(input)
      expect(() => { h.service.assertAdmissible(id) }).not.toThrow()
      expect(await h.service.closeAccount(id)).toEqual({ ...input, closed: true })
      expect(await h.service.closeAccount(id)).toEqual({ ...input, closed: true })
      expect(() => { h.service.assertAdmissible(id) }).toThrow(expect.objectContaining({ code: 'BUDGET_ACCOUNT_CLOSED' }))
      await h.service.recordUsage({
        residentId: ResidentId('resident-1'), sessionId: SessionId('session-1'), turn: 1, at: 1,
        tokensIn: 10, tokensOut: 20, costMicros: 60,
      })
      expect(h.service.entries(id)).toHaveLength(1)
      expect(h.service.isTripped(id, new Date(1))).toBe(true)
      h.service.close()
      await h.accounts.close()
      await h.entries.close()
      const reopened = new BudgetServiceImpl(h.ctx,
        await h.ctx.storageDomain.open(budgetAccountDomainSpec), await h.ctx.storageDomain.open(budgetEntryDomainSpec),
        { boundResidentId: () => undefined }, { clock: { now: () => new Date(1) }, breakerWindowMinutes: 15 })
      expect(() => { reopened.assertAdmissible(id) }).toThrow(expect.objectContaining({ code: 'BUDGET_ACCOUNT_CLOSED' }))
      expect(await reopened.reopenAccount(id)).toEqual({ ...input, closed: false })
      expect(await reopened.reopenAccount(id)).toEqual({ ...input, closed: false })
      // Reopening keeps recorded spend, so the breaker still refuses until it is reset or its window passes.
      expect(() => { reopened.assertAdmissible(id) }).toThrow(expect.objectContaining({ code: 'BUDGET_LIMIT_EXCEEDED' }))
      expect(reopened.entries(id)).toHaveLength(1)
      expect(reopened.isTripped(id)).toBe(true)
      await reopened.reset(id, 'owner', SessionId('session-1'), new Date(1))
      expect(() => { reopened.assertAdmissible(id) }).not.toThrow()
    } finally {
      await h.ctx.fiber.dispose()
    }
  })

  it('reports missing accounts and refuses lifecycle changes after service shutdown', async () => {
    const h = await openLedger()
    try {
      await expect(h.service.closeAccount(id)).rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_NOT_FOUND' })
      await expect(h.service.reopenAccount(id)).rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_NOT_FOUND' })
      expect(() => { h.service.assertAdmissible(id) }).toThrow(expect.objectContaining({ code: 'BUDGET_ACCOUNT_NOT_FOUND' }))
      h.service.close()
      await expect(h.service.closeAccount(id)).rejects.toMatchObject({ code: 'BUDGET_CLOSED' })
      await expect(h.service.reopenAccount(id)).rejects.toMatchObject({ code: 'BUDGET_CLOSED' })
      expect(() => { h.service.assertAdmissible(id) }).toThrow(expect.objectContaining({ code: 'BUDGET_CLOSED' }))
      expect(() => { h.service.admitSession(Session.create(SessionId('stopped')), 1) })
        .toThrow(expect.objectContaining({ code: 'BUDGET_CLOSED' }))
    } finally {
      await h.ctx.fiber.dispose()
    }
  })
  it('checks closure in the actual resident pre-step admission and delegates unbound or open sessions', async () => {
    const h = await mountBudget(15, true)
    try {
      const harness = await mountAgentLoopTestHarness(h.ctx)
      const agent = await harness.create(SessionId('admission'))
      const enter = () => agentEvents(h.ctx, agent).waterfall('agent/pre-step', {
        messages: [], turn: 1, step: 1, signal: new AbortController().signal,
      }, async () => ({ kind: 'enter' as const, messages: [] }))
      await expect(enter()).resolves.toEqual({ kind: 'enter', messages: [] })
      h.bindings.set(agent.session.id, ResidentId('resident-1'))
      await expect(enter()).rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_REQUIRED' })
      await h.ctx.budget.createAccount(input)
      await expect(enter()).resolves.toEqual({ kind: 'enter', messages: [] })
      await h.ctx.budget.closeAccount(id)
      await expect(enter()).rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_CLOSED' })
      await h.ctx.budget.reopenAccount(id)
      await expect(enter()).resolves.toEqual({ kind: 'enter', messages: [] })
      const circleId = BudgetAccountId('circle-budget')
      const projectId = BudgetAccountId('project-budget')
      await h.ctx.budget.createAccount({ ...input, id: circleId, owner: { kind: 'circle', ref: 'circle' } })
      await h.ctx.budget.createAccount({ ...input, id: projectId, owner: { kind: 'project', ref: 'project' } })
      h.ctx.budget.registerAttribution({ circleOf: () => 'circle', projectOf: () => 'project' })
      await h.ctx.budget.closeAccount(circleId)
      await expect(enter()).rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_CLOSED' })
      await h.ctx.budget.reopenAccount(circleId)
      await h.ctx.budget.closeAccount(projectId)
      await expect(enter()).rejects.toMatchObject({ code: 'BUDGET_ACCOUNT_CLOSED' })
      await h.ctx.budget.reopenAccount(projectId)
      await expect(enter()).resolves.toEqual({ kind: 'enter', messages: [] })
    } finally {
      await stop(h.ctx)
    }
  })

})
