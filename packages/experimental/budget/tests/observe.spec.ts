import { describe, expect, it } from 'vitest'
import { createMessage, type TokenUsage } from '@moonweaveai/cantilune-llm'
import { RetryId } from '@moonweaveai/cantilune-llm-retry'
import type {} from '@moonweaveai/cantilune-llm-retry/types'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { Session, SessionId, SessionSeq, type SessionEvent } from '@moonweaveai/cantilune-session'
import { BudgetAccountId, type BudgetOwner } from '../src/index.ts'
import { openLedger, stop, zeroTotals, type OpenLedger } from './harness.ts'

const resident = ResidentId('resident-a')
const fee: TokenUsage = { inputTokens: 10, outputTokens: 4, cacheReadTokens: 1, cacheWriteTokens: 2, costUsd: 0.00015 }

function sessionFor(ledger: OpenLedger, id = 'session-a'): Session {
  const session = Session.create(SessionId(id))
  ledger.bindings.set(session.id, resident)
  return session
}

function turn(type: 'turn/start' | 'turn/end', turnNumber: number, time: number): SessionEvent {
  if (type === 'turn/start') {
    return { type, seq: SessionSeq(turnNumber), time, data: { turn: turnNumber } }
  }
  return { type, seq: SessionSeq(turnNumber + 10), time, data: { turn: turnNumber, reason: { kind: 'completed' } } }
}

function attempt(usage: TokenUsage | undefined, step = 1): SessionEvent<'assistant/attempt'> {
  return {
    type: 'assistant/attempt',
    seq: SessionSeq(step + 20),
    time: 1,
    data: {
      turn: 1,
      step,
      stream: usage === undefined ? [] : [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage } }],
    },
  }
}

function message(usage: TokenUsage | undefined, stream: TokenUsage | undefined): SessionEvent<'assistant/message'> {
  return {
    type: 'assistant/message',
    seq: SessionSeq(30),
    time: 1,
    surfaceOp: 'append',
    data: {
      turn: 1,
      step: 1,
      message: createMessage({
        role: 'assistant',
        content: [],
        source: { kind: 'model', provider: 'mock', model: 'mock' },
      }),
      stream: stream === undefined ? [] : [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage: stream } }],
      ...usage === undefined ? {} : { usage },
    },
  }
}

describe('resident usage observation', () => {
  it('charges the turn delta from the token projection and the provider fee', async () => {
    const ledger = await openLedger()
    try {
      const account = await ledger.service.createAccount({
        id: BudgetAccountId('resident-a'),
        owner: { kind: 'resident', ref: resident },
        daily: 1_000, monthly: 1_000, breakerRate: 100,
      })
      const session = sessionFor(ledger)
      await ledger.service.observe(session, turn('turn/start', 1, 1))
      await ledger.service.observe(session, attempt(undefined))
      await ledger.service.observe(session, message(undefined, fee))
      ledger.totals = { uncachedInputTokens: 10, outputTokens: 4, cacheReadTokens: 1, cacheWriteTokens: 2 }
      await ledger.service.observe(session, turn('turn/end', 1, 50))
      await ledger.service.observe(session, turn('turn/start', 2, 51))
      await ledger.service.observe(session, turn('turn/end', 2, 52))
      await ledger.service.drain()
      expect(ledger.service.entries(account.id)).toEqual([expect.objectContaining({
        tokensIn: 13, tokensOut: 4, costMicros: 150, at: 50, reason: 'model-usage',
      })])
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('ignores unbound sessions, events outside the open turn, and an unusable event time', async () => {
    const ledger = await openLedger()
    try {
      const account = await ledger.service.createAccount({
        id: BudgetAccountId('resident-a'),
        owner: { kind: 'resident', ref: resident } satisfies BudgetOwner,
        daily: 1_000, monthly: 1_000, breakerRate: 1,
      })
      const unbound = Session.create(SessionId('unbound'))
      await ledger.service.observe(unbound, turn('turn/start', 1, 1))
      const session = sessionFor(ledger)
      await ledger.service.observe(session, attempt(fee))
      await ledger.service.observe(session, {
        type: 'llm/retry-started', seq: SessionSeq(4), time: 1,
        data: { retryId: RetryId('before-start'), turn: 1, step: 1, retry: 1 },
      })
      await ledger.service.observe(session, { type: 'step/start', seq: SessionSeq(5), time: 1, data: { turn: 1, step: 1 } })
      await ledger.service.observe(session, turn('turn/start', 1, 1))
      await ledger.service.observe(session, message(fee, undefined))
      await ledger.service.observe(session, {
        type: 'llm/retry-started', seq: SessionSeq(6), time: 1,
        data: { retryId: RetryId('other-turn'), turn: 9, step: 1, retry: 1 },
      })
      await ledger.service.observe(session, turn('turn/end', 2, 10))
      await ledger.service.observe(session, turn('turn/end', 1, Number.NaN))
      expect(ledger.errors.some(error => error.includes('no usable event time'))).toBe(true)
      expect(ledger.service.entries(account.id)).toEqual([])
      ledger.service.close()
      await ledger.service.observe(session, turn('turn/start', 3, 1))
    } finally {
      await stop(ledger.ctx)
    }
  })

  it('logs a missing projection, an invalid fee, a regressed total, and a failed write', async () => {
    const ledger = await openLedger()
    try {
      await ledger.service.createAccount({
        id: BudgetAccountId('resident-a'),
        owner: { kind: 'resident', ref: resident },
        daily: 1_000, monthly: 1_000, breakerRate: 1,
      })
      const session = sessionFor(ledger)
      ledger.totals = undefined
      await ledger.service.observe(session, turn('turn/start', 1, 1))
      ledger.totals = zeroTotals()
      await ledger.service.observe(session, turn('turn/start', 1, 1))
      await ledger.service.observe(session, attempt({ inputTokens: 1, outputTokens: 1, costUsd: -1 }))
      ledger.totals = { ...zeroTotals(), uncachedInputTokens: 1 }
      await ledger.service.observe(session, turn('turn/end', 1, 5))
      ledger.totals = { ...zeroTotals(), uncachedInputTokens: 4 }
      await ledger.service.observe(session, turn('turn/start', 2, 6))
      ledger.totals = zeroTotals()
      await ledger.service.observe(session, turn('turn/end', 2, 7))
      ledger.totals = zeroTotals()
      await ledger.service.observe(session, turn('turn/start', 3, 8))
      ledger.totals = undefined
      await ledger.service.observe(session, turn('turn/end', 3, 9))
      ledger.service.registerAttribution({
        circleOf: () => { throw new Error('attribution failed') },
        projectOf: () => undefined,
      })
      ledger.totals = zeroTotals()
      await ledger.service.observe(session, turn('turn/start', 4, 10))
      ledger.totals = { ...zeroTotals(), outputTokens: 3 }
      await ledger.service.observe(session, turn('turn/end', 4, 11))
      await ledger.service.drain()
      expect(ledger.errors.join('\n')).toContain('token usage projection is not registered')
      expect(ledger.errors.join('\n')).toContain('provider fee was invalid')
      expect(ledger.errors.join('\n')).toContain('token totals moved backwards')
      expect(ledger.errors.join('\n')).toContain('attribution failed')
      expect(ledger.service.entries(BudgetAccountId('resident-a'))).toEqual([])
    } finally {
      await stop(ledger.ctx)
    }
  })
})
