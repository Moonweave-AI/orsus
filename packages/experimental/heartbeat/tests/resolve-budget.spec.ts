import { TriggerEventId, type DutyLedgerRecord } from '@moonweaveai/cantilune-experimental-duty'
import { SessionId } from '@moonweaveai/cantilune-session'
import { describe, expect, it } from 'vitest'
import { idleAllowance, idleSpend, isExhausted } from '../src/budget.ts'
import { HeartbeatError } from '../src/errors.ts'
import { resolveHeartbeatSpec } from '../src/resolve.ts'

const defaults = { intervalMinutes: 30, jitterMinutes: 5, timeZone: 'UTC', idleBudgetShare: 0.2 }

describe('resolveHeartbeatSpec', () => {
  it('fills every omitted field from the defaults', () => {
    expect(resolveHeartbeatSpec({}, defaults)).toEqual({
      intervalMinutes: 30, jitterMinutes: 5, timeZone: 'UTC', quietHours: [], checklist: [], idleBudgetShare: 0.2,
    })
  })

  it('keeps charter values over the defaults', () => {
    const activeHours = { start: '08:00', end: '20:00' }
    expect(resolveHeartbeatSpec({
      intervalMinutes: 60, jitterMinutes: 10, timeZone: 'Asia/Tokyo', activeHours, quietHours: [{ start: '12:00', end: '13:00' }],
      checklist: ['Check mail'], idleBudgetShare: 0.5,
    }, defaults)).toEqual({
      intervalMinutes: 60, jitterMinutes: 10, timeZone: 'Asia/Tokyo', activeHours, quietHours: [{ start: '12:00', end: '13:00' }],
      checklist: ['Check mail'], idleBudgetShare: 0.5,
    })
  })

  it('rejects a jitter that the defaults make too large for the interval', () => {
    expect(() => resolveHeartbeatSpec({ intervalMinutes: 5 }, defaults)).toThrow(HeartbeatError)
    expect(() => resolveHeartbeatSpec({ intervalMinutes: 5 }, defaults)).toThrow(/jitterMinutes \(5\) must be below intervalMinutes \(5\)/u)
  })
})

describe('idle budget', () => {
  it('takes the smaller of the charter share and the cap, and shares the token limit', () => {
    expect(idleAllowance({ dailyCostLimitUsd: 10, dailyTokenLimit: 1000 }, 0.2, undefined)).toEqual({ usd: 2, tokens: 200 })
    expect(idleAllowance({ dailyCostLimitUsd: 10 }, 0.2, 1)).toEqual({ usd: 1, tokens: undefined })
    expect(idleAllowance({ dailyCostLimitUsd: 10 }, 0.2, 5)).toEqual({ usd: 2, tokens: undefined })
    expect(idleAllowance({}, 0.2, 3)).toEqual({ usd: 3, tokens: undefined })
    expect(idleAllowance({}, 0.2, undefined)).toEqual({ usd: undefined, tokens: undefined })
  })

  const row = (eventId: string, usage: { at: number; tokens: number; costUsd?: number }[] | undefined): DutyLedgerRecord => ({
    id: eventId,
    eventId: TriggerEventId(eventId),
    occurredAt: 0,
    stageOutcomes: {},
    timings: { receivedAt: 0, completedAt: 0, durationMs: 0 },
    decision: { decision: 'dropped', reason: 'duplicate', eventId: TriggerEventId(eventId) },
    usage: usage?.map(entry => ({ ...entry, sessionId: SessionId('s'), turn: 1 })),
    createdAt: 0,
  })

  it('sums only heartbeat rows and samples since the day start', () => {
    const rows = [
      row('heartbeat:a:1', [{ at: 100, tokens: 10, costUsd: 0.5 }, { at: 5, tokens: 99, costUsd: 9 }]),
      row('heartbeat:a:2', [{ at: 200, tokens: 20 }]),
      row('heartbeat:a:3', undefined),
      row('feed:other', [{ at: 300, tokens: 1000, costUsd: 5 }]),
    ]
    expect(idleSpend(rows, 50)).toEqual({ usd: 0.5, tokens: 30 })
  })

  it('is exhausted when unbounded or when either unit reaches its allowance', () => {
    expect(isExhausted({}, { usd: 0, tokens: 0 })).toBe(true)
    expect(isExhausted({ usd: 1 }, { usd: 0.99, tokens: 1e9 })).toBe(false)
    expect(isExhausted({ usd: 1 }, { usd: 1, tokens: 0 })).toBe(true)
    expect(isExhausted({ tokens: 100 }, { usd: 0, tokens: 100 })).toBe(true)
    expect(isExhausted({ usd: 1, tokens: 100 }, { usd: 0.5, tokens: 50 })).toBe(false)
  })
})
