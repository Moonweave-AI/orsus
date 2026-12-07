import { describe, expect, it } from 'vitest'
import { SessionId } from '@moonweaveai/cantilune-session'
import {
  BudgetAccountId, budgetEntrySchema, environmentUsageKey, limitState, type BudgetAccountInput, type BudgetEntry,
} from '../src/index.ts'
import { openLedger, stop } from './harness.ts'

const at = Date.parse('2026-12-03T08:00:00.000Z')

function account(ref: string): BudgetAccountInput {
  return {
    id: BudgetAccountId(`budget-${ref}`),
    owner: { kind: 'resident', ref },
    daily: 1_000,
    monthly: 5_000,
    breakerRate: 100,
  }
}

describe('environment usage', () => {
  it('writes a row under the owner account that carries resources and no cost', async () => {
    const ledger = await openLedger()
    try {
      const created = await ledger.service.createAccount(account('res-1'))
      const entry = await ledger.service.recordEnvironmentUsage({
        owner: { kind: 'resident', ref: 'res-1' },
        environmentId: 'env_a',
        at,
        cpuSeconds: 12.5,
        gpuSeconds: 3,
        diskMiB: 2048,
      })
      expect(entry).toEqual({
        accountId: created.id,
        at,
        tokensIn: 0,
        tokensOut: 0,
        costMicros: 0,
        reason: 'environment-usage',
        environment: { environmentId: 'env_a', cpuSeconds: 12.5, gpuSeconds: 3, diskMiB: 2048 },
      })
      expect(ledger.service.entries(created.id)).toEqual([entry])
      expect(budgetEntrySchema.parse(entry)).toEqual(entry)
      const [key] = [...ledger.entries.table('entries').entries()].map(([row]) => row)
      expect(key).toBe(environmentUsageKey(created.id, 'env_a', at))
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('adds two samples taken at one instant and keeps the latest disk gauge', async () => {
    const ledger = await openLedger()
    try {
      const created = await ledger.service.createAccount(account('res-1'))
      const owner = { kind: 'resident', ref: 'res-1' } as const
      await ledger.service.recordEnvironmentUsage({ owner, environmentId: 'env_a', at, cpuSeconds: 2, gpuSeconds: 1, diskMiB: 10 })
      const merged = await ledger.service.recordEnvironmentUsage({ owner, environmentId: 'env_a', at, cpuSeconds: 3, gpuSeconds: 0 })
      expect(merged?.environment).toEqual({ environmentId: 'env_a', cpuSeconds: 5, gpuSeconds: 1, diskMiB: 10 })
      expect(ledger.service.entries(created.id)).toHaveLength(1)
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('omits the disk gauge when the provider cannot measure it', async () => {
    const ledger = await openLedger()
    try {
      await ledger.service.createAccount(account('res-1'))
      const entry = await ledger.service.recordEnvironmentUsage({
        owner: { kind: 'resident', ref: 'res-1' }, environmentId: 'env_a', at, cpuSeconds: 1, gpuSeconds: 0,
      })
      expect(entry?.environment).toEqual({ environmentId: 'env_a', cpuSeconds: 1, gpuSeconds: 0 })
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('never moves the daily, monthly, or breaker totals', async () => {
    const ledger = await openLedger()
    try {
      const created = await ledger.service.createAccount(account('res-1'))
      ledger.clockMs = at
      await ledger.service.recordEnvironmentUsage({
        owner: { kind: 'resident', ref: 'res-1' }, environmentId: 'env_a', at, cpuSeconds: 9_999, gpuSeconds: 9_999, diskMiB: 9_999,
      })
      expect(ledger.service.state(created.id)).toEqual({
        tripped: false,
        windowSpendMicros: 0,
        dailySpendMicros: 0,
        monthlySpendMicros: 0,
        dailyExceeded: false,
        monthlyExceeded: false,
      })
      ledger.service.assertAdmissible(created.id)
      const rows: BudgetEntry[] = [...ledger.service.entries(created.id)]
      expect(limitState({ entries: rows, at, windowMs: 60_000, daily: 1, monthly: 1, breakerRate: 1 }).dailySpendMicros).toBe(0)
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('keeps accepting delayed usage on a closed account and logs a missing account', async () => {
    const ledger = await openLedger()
    try {
      const created = await ledger.service.createAccount(account('res-1'))
      await ledger.service.closeAccount(created.id)
      const entry = await ledger.service.recordEnvironmentUsage({
        owner: { kind: 'resident', ref: 'res-1' }, environmentId: 'env_a', at, cpuSeconds: 1, gpuSeconds: 0,
      })
      expect(entry?.accountId).toBe(created.id)
      await expect(ledger.service.recordEnvironmentUsage({
        owner: { kind: 'project', ref: 'no-account' }, environmentId: 'env_b', at, cpuSeconds: 1, gpuSeconds: 0,
      })).resolves.toBeUndefined()
      expect(ledger.errors).toEqual([
        "budget: no project account for 'no-account'; environment usage of 'env_b' was not recorded",
      ])
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('rejects unusable ids, instants, and amounts', async () => {
    const ledger = await openLedger()
    try {
      await ledger.service.createAccount(account('res-1'))
      const base = { owner: { kind: 'resident', ref: 'res-1' } as const, environmentId: 'env_a', at, cpuSeconds: 1, gpuSeconds: 0 }
      for (const bad of [
        { ...base, owner: { kind: 'resident' as const, ref: '' } },
        { ...base, environmentId: '' },
        { ...base, at: -1 },
        { ...base, cpuSeconds: -1 },
        { ...base, gpuSeconds: Number.NaN },
        { ...base, diskMiB: Number.POSITIVE_INFINITY },
      ]) {
        await expect(ledger.service.recordEnvironmentUsage(bad)).rejects.toMatchObject({ code: 'BUDGET_INPUT_INVALID' })
      }
      expect(ledger.service.entries(BudgetAccountId('budget-res-1'))).toEqual([])
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('still reads model-usage rows that carry a session', () => {
    const row = budgetEntrySchema.parse({
      accountId: 'a', at, tokensIn: 1, tokensOut: 1, costMicros: 1, sessionId: 's', reason: 'model-usage',
    })
    expect(row.sessionId).toBe(SessionId('s'))
    expect(row.environment).toBeUndefined()
  })
})
