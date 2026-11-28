import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { SessionId } from '@moonweaveai/dsh-session'
import {
  BudgetAccountId, BudgetError, budgetAccountDomainSpec, budgetAccountSchema, budgetEntryDomainSpec,
  budgetEntrySchema, type BudgetAccount, type BudgetAccountInput, type BudgetOwner,
} from '../src/index.ts'
import { followDailyLimit } from '../src/ledger.ts'
import { openLedger, stop } from './harness.ts'

const resident = ResidentId('resident-a')
const session = SessionId('session-a')
const at = Date.parse('2026-02-01T00:00:00.000Z')
const windowMs = 15 * 60_000

function input(owner: BudgetOwner, id = owner.ref, caps: Partial<Pick<BudgetAccountInput, 'daily' | 'monthly' | 'breakerRate'>> = {}): BudgetAccountInput {
  return {
    id: BudgetAccountId(id),
    owner,
    daily: caps.daily ?? 1_000,
    monthly: caps.monthly ?? 5_000,
    breakerRate: caps.breakerRate ?? 100,
  }
}

describe('budget accounts', () => {
  it('stores each owner once and reads it back', async () => {
    const ledger = await openLedger()
    try {
      expect(budgetAccountDomainSpec.name).toBe('budget_account')
      expect(budgetEntryDomainSpec.name).toBe('budget_entry')
      for (const kind of ['resident', 'circle', 'project', 'global'] as const) {
        const account = await ledger.service.createAccount(input({ kind, ref: `${kind}-1` }))
        expect(ledger.service.getAccount(account.id)).toEqual(account)
        expect(ledger.service.accountFor({ kind, ref: `${kind}-1` })).toEqual(account)
        expect(budgetAccountSchema.parse(account).owner).toEqual({ kind, ref: `${kind}-1` })
      }
      expect(ledger.service.accountFor({ kind: 'resident', ref: 'missing' })).toBeUndefined()
      expect(ledger.service.getAccount(BudgetAccountId('missing'))).toBeUndefined()
      expect(ledger.service.entries(BudgetAccountId('missing'))).toEqual([])
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('rejects an unusable account and a duplicate id or owner', async () => {
    const ledger = await openLedger()
    try {
      const created = await ledger.service.createAccount(input({ kind: 'resident', ref: resident }))
      await expect(ledger.service.createAccount(input({ kind: 'circle', ref: 'other' }, created.id))).rejects.toMatchObject({
        code: 'BUDGET_ACCOUNT_EXISTS',
      })
      await expect(ledger.service.createAccount(input({ kind: 'resident', ref: resident }, 'other-id'))).rejects.toMatchObject({
        code: 'BUDGET_ACCOUNT_EXISTS',
      })
      await expect(ledger.service.createAccount(input({ kind: 'resident', ref: '' }))).rejects.toBeInstanceOf(BudgetError)
      await expect(ledger.service.createAccount({ ...input({ kind: 'circle', ref: 'c' }), id: BudgetAccountId('') })).rejects.toMatchObject({
        code: 'BUDGET_INPUT_INVALID',
      })
      await expect(ledger.service.createAccount({ ...input({ kind: 'circle', ref: 'c2' }), daily: 1.5 })).rejects.toMatchObject({
        code: 'BUDGET_INPUT_INVALID',
      })
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('parses stored entry rows for both reasons and rejects an unknown reason', () => {
    const parsed = budgetEntrySchema.parse({
      accountId: 'account-1', at: 5, tokensIn: 1, tokensOut: 2, costMicros: 3, sessionId: 'session-1', reason: 'model-usage',
    })
    expect(parsed.reason).toBe('model-usage')
    expect(budgetEntrySchema.parse({ ...parsed, reason: 'human-reset' }).reason).toBe('human-reset')
    expect(() => budgetEntrySchema.parse({ ...parsed, reason: 'other' })).toThrow()
  })
})

describe('a daily limit that follows the charter', () => {
  const ratios = { monthlyDays: 30, breakerDailyFraction: 0.5 }

  it.each([
    ['monthly limit', { monthly: 7_000_000, breakerRate: 2_500_000 }, { monthly: 7_000_000 }, { breakerRate: 10_000_000 }],
    ['breaker rate', { monthly: 150_000_000, breakerRate: 1_000_000 }, { breakerRate: 1_000_000 }, { monthly: 600_000_000 }],
  ])('keeps only a hand-set %s as a ceiling', (_name, own, ceilings, derived) => {
    const account = {
      id: BudgetAccountId('a'), owner: { kind: 'resident' as const, ref: 'resident-a' }, daily: 5_000_000, ...own,
    }
    const followed = followDailyLimit(account as BudgetAccount, 20, ratios)
    expect(followed?.ceilings).toEqual(ceilings)
    expect(followed).toMatchObject({ daily: 20_000_000, ...ceilings, ...derived })
  })

  it.each([
    ['cannot derive limits from it', 1e12],
    ['would raise every stored limit', 20],
  ])('keeps the stored limits when the charter names no limit and the last one %s', async (_name, lastNamed) => {
    const ledger = await openLedger()
    try {
      const stored = await ledger.service.createAccount(
        input({ kind: 'resident', ref: 'resident-a' }, 'followed', { daily: 5_000_000, monthly: 7_000_000, breakerRate: 1_000_000 }))
      const release = ledger.service.followCharterLimits({ current: () => undefined, lastNamed: () => lastNamed })
      expect(ledger.service.getAccount(stored.id)).toEqual(stored)
      release()
    } finally {
      await stop(ledger.ctx)
    }
  })
})

describe('breaker and caps', () => {
  it('trips only the charged account and clears that breaker at window end or on human reset', async () => {
    const ledger = await openLedger()
    try {
      const circleA = await ledger.service.createAccount(input({ kind: 'circle', ref: 'circle-a' }, 'circle-a', { daily: 50, breakerRate: 100 }))
      const circleB = await ledger.service.createAccount(input({ kind: 'circle', ref: 'circle-b' }, 'circle-b'))
      const payer = await ledger.service.createAccount(input({ kind: 'resident', ref: resident }, 'resident-a', { breakerRate: 100 }))
      ledger.service.registerAttribution({
        circleOf: () => 'circle-a',
        projectOf: () => undefined,
      })
      await ledger.service.recordUsage({
        residentId: resident, sessionId: session, turn: 1, at, tokensIn: 10, tokensOut: 4, costMicros: 150,
      })
      ledger.clockMs = at
      expect(ledger.service.isTripped(circleA.id)).toBe(true)
      expect(ledger.service.state(circleA.id).tripped).toBe(true)
      expect(ledger.service.isTripped(payer.id)).toBe(true)
      expect(ledger.service.isTripped(circleB.id)).toBe(false)
      expect(ledger.service.isTripped(circleA.id, new Date(at + windowMs - 1))).toBe(true)
      expect(ledger.service.isTripped(circleA.id, new Date(at + windowMs))).toBe(false)
      expect(ledger.service.isTripped(circleB.id, new Date(at + windowMs - 1))).toBe(false)
      const state = ledger.service.state(circleA.id, new Date(at))
      expect(state).toMatchObject({
        tripped: true, windowSpendMicros: 150, dailySpendMicros: 150, dailyExceeded: true, monthlyExceeded: false,
      })
      await ledger.service.reset(circleA.id, 'human-1', session, new Date(at))
      await ledger.service.reset(circleA.id, 'human-1', session, new Date(at + 1_000))
      await ledger.service.reset(circleA.id, 'human-1', session, new Date(at + 500))
      expect(ledger.service.isTripped(circleA.id, new Date(at + 1_000))).toBe(false)
      expect(ledger.service.state(circleA.id, new Date(at)).dailyExceeded).toBe(true)
      expect(ledger.service.isTripped(circleB.id, new Date(at))).toBe(false)
      expect(ledger.service.entries(circleB.id)).toEqual([])
      const rows = ledger.service.entries(circleA.id)
      expect(rows.map(row => row.reason)).toEqual(['human-reset', 'model-usage', 'human-reset', 'human-reset'])
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('keeps January spend out of the February caps and replaces one turn in place', async () => {
    const ledger = await openLedger()
    try {
      const account = await ledger.service.createAccount(input({ kind: 'resident', ref: resident }, 'resident-calendar', {
        daily: 10, monthly: 20, breakerRate: 1_000,
      }))
      await ledger.service.recordUsage({
        residentId: resident, sessionId: session, turn: 1, at: Date.parse('2026-01-31T23:00:00.000Z'),
        tokensIn: 1, tokensOut: 1, costMicros: 80,
      })
      await ledger.service.recordUsage({
        residentId: resident, sessionId: session, turn: 2, at, tokensIn: 2, tokensOut: 3, costMicros: 40,
      })
      await ledger.service.recordUsage({
        residentId: resident, sessionId: session, turn: 2, at: at + 1, tokensIn: 9, tokensOut: 8, costMicros: 30,
      })
      const february = ledger.service.state(account.id, new Date(at + 1))
      expect(february.dailySpendMicros).toBe(30)
      expect(february.monthlySpendMicros).toBe(30)
      expect(february.dailyExceeded).toBe(true)
      expect(february.monthlyExceeded).toBe(true)
      expect(ledger.service.state(account.id, new Date(Date.parse('2026-01-31T23:30:00.000Z'))).monthlySpendMicros).toBe(80)
      expect(ledger.service.entries(account.id)).toHaveLength(2)
      expect(ledger.service.entries(account.id)[1]).toMatchObject({ tokensIn: 9, costMicros: 30, at: at + 1 })
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('logs a missing payer, skips an empty attribution ref, and fails closed on a bad query', async () => {
    const ledger = await openLedger()
    try {
      const dispose = ledger.service.registerAttribution({
        circleOf: () => '',
        projectOf: () => 'project-missing',
      })
      const second = ledger.service.registerAttribution({
        circleOf: () => 'circle-later',
        projectOf: () => undefined,
      })
      await ledger.service.createAccount(input({ kind: 'resident', ref: resident }, 'resident-a'))
      await ledger.service.createAccount(input({ kind: 'circle', ref: 'circle-later' }, 'circle-later'))
      const rows = await ledger.service.recordUsage({
        residentId: resident, sessionId: session, turn: 4, at, tokensIn: 1, tokensOut: 1, costMicros: 5,
      })
      expect(rows.map(row => row.accountId)).toEqual([
        BudgetAccountId('resident-a'), BudgetAccountId('circle-later'),
      ])
      expect(ledger.errors).toEqual(["budget: no project account for 'project-missing'; that share was not recorded"])
      dispose()
      dispose()
      second()
      await expect(ledger.service.recordUsage({
        residentId: ResidentId(''), sessionId: session, turn: 5, at, tokensIn: 1, tokensOut: 1, costMicros: 1,
      })).rejects.toMatchObject({ code: 'BUDGET_INPUT_INVALID' })
      expect(() => ledger.service.isTripped(BudgetAccountId('nope'), new Date(at))).toThrow(BudgetError)
      expect(() => ledger.service.state(BudgetAccountId('resident-a'), new Date(Number.NaN))).toThrow(BudgetError)
      expect(() => ledger.service.isTripped(BudgetAccountId('resident-a'), new Date(-1))).toThrow(BudgetError)
      await expect(ledger.service.reset(BudgetAccountId('resident-a'), '', session, new Date(at))).rejects.toMatchObject({
        code: 'BUDGET_INPUT_INVALID',
      })
      await expect(ledger.service.reset(BudgetAccountId('nope'), 'human', session)).rejects.toMatchObject({
        code: 'BUDGET_ACCOUNT_NOT_FOUND',
      })
      const huge = await ledger.service.createAccount(input({ kind: 'global', ref: 'deployment' }, 'global-1'))
      await ledger.service.recordUsage({
        residentId: resident, sessionId: session, turn: 6, at, tokensIn: 0, tokensOut: 0, costMicros: Number.MAX_SAFE_INTEGER,
      })
      // The global account is not a model-usage payer. Overflow is on the resident account.
      await ledger.service.recordUsage({
        residentId: resident, sessionId: session, turn: 7, at: at + 1, tokensIn: 0, tokensOut: 0, costMicros: Number.MAX_SAFE_INTEGER,
      })
      expect(() => ledger.service.isTripped(BudgetAccountId('resident-a'), new Date(at + 1))).toThrow(BudgetError)
      expect(ledger.service.isTripped(huge.id, new Date(at + 1))).toBe(false)
      ledger.service.close()
      expect(() => ledger.service.registerAttribution({
        circleOf: () => undefined,
        projectOf: () => undefined,
      })).toThrow(BudgetError)
      expect(() => ledger.service.getAccount(BudgetAccountId('resident-a'))).toThrow(BudgetError)
      await expect(ledger.service.createAccount(input({ kind: 'circle', ref: 'after-close' }, 'after'))).rejects.toMatchObject({
        code: 'BUDGET_CLOSED',
      })
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('does not let a later reset hide an earlier query, and charges no one when every account is missing', async () => {
    const ledger = await openLedger()
    try {
      const account = await ledger.service.createAccount(input({ kind: 'resident', ref: resident }, 'resident-a', { breakerRate: 1 }))
      await ledger.service.recordUsage({
        residentId: resident, sessionId: session, turn: 1, at, tokensIn: 1, tokensOut: 1, costMicros: 20,
      })
      await ledger.service.reset(account.id, 'human-1', session, new Date(at + 5_000))
      expect(ledger.service.isTripped(account.id, new Date(at))).toBe(true)
      expect(ledger.service.isTripped(account.id, new Date(at + 5_000))).toBe(false)
      ledger.errors.length = 0
      const none = await ledger.service.recordUsage({
        residentId: ResidentId('resident-b'), sessionId: session, turn: 2, at, tokensIn: 1, tokensOut: 1, costMicros: 1,
      })
      expect(none).toEqual([])
      expect(ledger.errors).toEqual(["budget: no resident account for 'resident-b'; that share was not recorded"])
    } finally {
      await stop(ledger.ctx)
    }
  })
})
