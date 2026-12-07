import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import TokenMeter from '@moonweaveai/cantilune-token-meter'
import { Session, SessionId, SessionSeq } from '@moonweaveai/cantilune-session'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import {
  apply, BudgetServiceImpl, Config, MAX_BREAKER_WINDOW_MINUTES, budgetAccountDomainSpec,
  budgetEntryDomainSpec, inject, name,
} from '../src/index.ts'
import { appendUsageTurn, mountBudget, stop } from './harness.ts'

describe('budget plugin', () => {
  it('rejects a window that is not a positive safe minute count', () => {
    expect(name).toBe('budget')
    expect(inject).toEqual(['storageDomain', 'residentBindings', 'tokenMeter', 'sessionProjections'])
    expect(Config({})).toEqual({ breakerWindowMinutes: 15 })
    expect(Config({ breakerWindowMinutes: MAX_BREAKER_WINDOW_MINUTES }).breakerWindowMinutes)
      .toBe(MAX_BREAKER_WINDOW_MINUTES)
    expect(() => Config({ breakerWindowMinutes: 0 })).toThrow()
    expect(() => Config({ breakerWindowMinutes: 1.5 })).toThrow()
    expect(() => Config({ breakerWindowMinutes: MAX_BREAKER_WINDOW_MINUTES + 1 })).toThrow()
  })

  it('starts through the default clock and stops cleanly', async () => {
    const mounted = await mountBudget()
    const ctx = new Context()
    try {
      expect(mounted.ctx.budget).toBeDefined()
      await stop(mounted.ctx)
      expect(mounted.ctx.get('budget')).toBeUndefined()
      await mountMemoryStorageDomain(ctx)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(TokenMeter)
      await ctx.plugin({
        name: 'test-resident-bindings',
        apply(inner: Context) {
          inner.provide('residentBindings', { boundResidentId: () => undefined })
        },
      })
      await apply(ctx, Config({}))
      expect(ctx.budget).toBeDefined()
    } finally {
      await stop(ctx)
    }
  })

  it('closes the account domain when opening entries fails after accounts open', async () => {
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx)
      const opened = ctx.storageDomain.open.bind(ctx.storageDomain)
      const spy = vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec, migration) => {
        if (spec === budgetEntryDomainSpec) throw new Error('budget_entry open failed')
        return opened(spec, migration)
      })
      await expect(apply(ctx, Config({}))).rejects.toThrow('budget_entry open failed')
      spy.mockRestore()
      const accounts = await ctx.storageDomain.open(budgetAccountDomainSpec)
      expect(accounts.name).toBe('budget_account')
      await accounts.close()
    } finally {
      await stop(ctx)
    }
  })

  it('uses the tokenUsage projection and ctx.logger when deps omit totalsOf and log', async () => {
    const ctx = new Context()
    try {
      await mountMemoryStorageDomain(ctx)
      await ctx.plugin(SessionProjectionRegistry)
      const accounts = await ctx.storageDomain.open(budgetAccountDomainSpec)
      const entries = await ctx.storageDomain.open(budgetEntryDomainSpec)
      const errors: string[] = []
      const spy = vi.spyOn(ctx.logger, 'error').mockImplementation((message) => {
        errors.push(String(message))
      })
      const service = new BudgetServiceImpl(ctx, accounts, entries, {
        boundResidentId: () => ResidentId('resident-defaults'),
      }, {
        clock: systemClock,
        breakerWindowMinutes: 15,
      })
      await service.observe(Session.create(SessionId('defaults')), {
        type: 'turn/start',
        seq: SessionSeq(1),
        time: 1,
        data: { turn: 1 },
      })
      expect(errors.join('\n')).toContain('token usage projection is not registered')
      spy.mockRestore()
      service.close()
      await entries.close()
      await accounts.close()
    } finally {
      await stop(ctx)
    }
  })

  it('reports a resident turn that has no account through the service log', async () => {
    const mounted = await mountBudget()
    const errors: string[] = []
    const spy = vi.spyOn(mounted.ctx.logger, 'error').mockImplementation((message) => {
      errors.push(String(message))
    })
    try {
      const session = mounted.ctx.sessions.create(SessionId('missing-account'))
      mounted.bindings.set(session.id, ResidentId('resident-missing'))
      appendUsageTurn(session, { inputTokens: 2, outputTokens: 1, costUsd: 0.000001 })
      expect(errors.join('\n')).toContain("no resident account for 'resident-missing'")
    } finally {
      spy.mockRestore()
      await stop(mounted.ctx)
    }
  })
})
