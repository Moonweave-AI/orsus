import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { SessionId } from '@moonweaveai/cantilune-session'
import { BudgetAccountId } from '../../src/index.ts'
import { appendUsageTurn, mountBudget, stop } from '../harness.ts'

const windowMs = 15 * 60_000

describe('ADV-08 circle breaker isolation', () => {
  it('trips only the circle, resident, and project that the turn charged', async () => {
    const mounted = await mountBudget()
    const residentA = ResidentId('resident-a')
    const residentB = ResidentId('resident-b')
    try {
      const circleA = await mounted.ctx.budget.createAccount({
        id: BudgetAccountId('circle-a'), owner: { kind: 'circle', ref: 'circle-a' },
        daily: 1_000, monthly: 1_000, breakerRate: 100,
      })
      const circleB = await mounted.ctx.budget.createAccount({
        id: BudgetAccountId('circle-b'), owner: { kind: 'circle', ref: 'circle-b' },
        daily: 1_000, monthly: 1_000, breakerRate: 100,
      })
      const projectA = await mounted.ctx.budget.createAccount({
        id: BudgetAccountId('project-a'), owner: { kind: 'project', ref: 'project-a' },
        daily: 1_000, monthly: 1_000, breakerRate: 100,
      })
      const projectB = await mounted.ctx.budget.createAccount({
        id: BudgetAccountId('project-b'), owner: { kind: 'project', ref: 'project-b' },
        daily: 1_000, monthly: 1_000, breakerRate: 100,
      })
      await mounted.ctx.budget.createAccount({
        id: BudgetAccountId('resident-a'), owner: { kind: 'resident', ref: residentA },
        daily: 1_000, monthly: 1_000, breakerRate: 100,
      })
      await mounted.ctx.budget.createAccount({
        id: BudgetAccountId('resident-b'), owner: { kind: 'resident', ref: residentB },
        daily: 1_000, monthly: 1_000, breakerRate: 100,
      })
      mounted.ctx.budget.registerAttribution({
        circleOf: id => id === residentA ? 'circle-a' : id === residentB ? 'circle-b' : undefined,
        projectOf: sessionId => sessionId === SessionId('session-a') ? 'project-a' : undefined,
      })
      const sessionA = mounted.ctx.sessions.create(SessionId('session-a'))
      const sessionB = mounted.ctx.sessions.create(SessionId('session-b'))
      mounted.bindings.set(sessionA.id, residentA)
      mounted.bindings.set(sessionB.id, residentB)
      appendUsageTurn(sessionA, {
        inputTokens: 10, outputTokens: 4, cacheReadTokens: 1, cacheWriteTokens: 2, costUsd: 0.00015,
      })
      appendUsageTurn(sessionB, { inputTokens: 1, outputTokens: 1, costUsd: 0.00001 }, 1)
      await mounted.ctx.budget.drain()
      const chargedAt = mounted.ctx.budget.entries(circleA.id)[0]?.at
      if (chargedAt === undefined) throw new Error('circle A received no usage')
      expect(mounted.ctx.budget.isTripped(circleA.id, new Date(chargedAt))).toBe(true)
      expect(mounted.ctx.budget.isTripped(BudgetAccountId('resident-a'), new Date(chargedAt))).toBe(true)
      expect(mounted.ctx.budget.isTripped(projectA.id, new Date(chargedAt))).toBe(true)
      expect(mounted.ctx.budget.isTripped(circleB.id, new Date(chargedAt))).toBe(false)
      expect(mounted.ctx.budget.isTripped(projectB.id, new Date(chargedAt))).toBe(false)
      expect(mounted.ctx.budget.isTripped(BudgetAccountId('resident-b'), new Date(chargedAt))).toBe(false)
      expect(mounted.ctx.budget.entries(circleB.id).every(entry => entry.costMicros <= 10)).toBe(true)
      expect(mounted.ctx.budget.isTripped(circleA.id, new Date(chargedAt + windowMs))).toBe(false)
      expect(mounted.ctx.budget.isTripped(circleB.id, new Date(chargedAt + windowMs))).toBe(false)
      await mounted.ctx.budget.reset(circleA.id, 'human-1', sessionA.id, new Date(chargedAt))
      expect(mounted.ctx.budget.isTripped(circleA.id, new Date(chargedAt))).toBe(false)
      expect(mounted.ctx.budget.isTripped(circleB.id, new Date(chargedAt))).toBe(false)
      expect(mounted.ctx.budget.entries(circleA.id).map(entry => entry.accountId)).toEqual([circleA.id, circleA.id])
    } finally {
      await stop(mounted.ctx)
    }
  })
})
