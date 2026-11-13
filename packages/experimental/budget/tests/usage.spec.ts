import { describe, expect, it } from 'vitest'
import {
  beginTurn, costUsdToMicros, noteRetry, noteSample, turnCharge, type UsageTotals,
} from '../src/index.ts'

const zero: UsageTotals = {
  uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
}

describe('provider fee conversion', () => {
  it('treats an omitted fee as zero and rounds a positive fee to micros', () => {
    expect(costUsdToMicros(undefined)).toBe(0)
    expect(costUsdToMicros(0)).toBe(0)
    expect(costUsdToMicros(0.000001)).toBe(1)
    expect(costUsdToMicros(0.0000015)).toBe(2)
  })

  it('rejects a fee that is not a finite non-negative micro amount', () => {
    expect(costUsdToMicros(-0.01)).toBeUndefined()
    expect(costUsdToMicros(Number.NaN)).toBeUndefined()
    expect(costUsdToMicros(Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(costUsdToMicros(1e20)).toBeUndefined()
  })
})

describe('turn usage fold', () => {
  it('replaces the fee for one step and adds it after a retry', () => {
    const started = beginTurn(1, zero)
    const replaced = noteSample(noteSample(started, 1, 1, { inputTokens: 1, outputTokens: 1, costUsd: 0.000005 }), 1, 1, {
      inputTokens: 1, outputTokens: 1, costUsd: 0.000002,
    })
    expect(replaced.steps[1]).toBe(2)
    const retried = noteSample(noteRetry(replaced, 1, 1), 1, 1, { inputTokens: 1, outputTokens: 1, costUsd: 0.000003 })
    expect(retried.steps[1]).toBe(5)
    const pending = noteSample(noteRetry(noteRetry(beginTurn(1, zero), 1, 1), 1, 2), 1, 1, {
      inputTokens: 1, outputTokens: 1, costUsd: 0.000001,
    })
    expect(pending.additive[1]).toBeUndefined()
    expect(pending.additive[2]).toBe(true)
  })

  it('ignores a sample or retry for another turn, and keeps an invalid turn invalid', () => {
    const started = beginTurn(1, zero)
    expect(noteSample(started, 2, 1, { inputTokens: 1, outputTokens: 1, costUsd: 0.000001 })).toBe(started)
    expect(noteRetry(started, 2, 1)).toBe(started)
    expect(noteRetry(started, 1, -1)).toBe(started)
    const invalid = noteSample(started, 1, 1, { inputTokens: 1, outputTokens: 1, costUsd: -1 })
    expect(invalid.invalid).toBe(true)
    expect(noteSample(invalid, 1, 1, { inputTokens: 1, outputTokens: 1, costUsd: 0.000001 })).toBe(invalid)
    expect(noteSample(started, 1, 1.5, { inputTokens: 1, outputTokens: 1, costUsd: 0.000001 }).invalid).toBe(true)
  })

  it('marks a turn invalid when two safe fees overflow', () => {
    const first = noteSample(beginTurn(1, zero), 1, 1, { inputTokens: 1, outputTokens: 0, costUsd: 4e9 })
    const overflow = noteSample(noteRetry(first, 1, 1), 1, 1, { inputTokens: 1, outputTokens: 0, costUsd: 6e9 })
    expect(overflow.invalid).toBe(true)
  })

  it('charges the projection delta and the per-step fees', () => {
    const state = noteSample(beginTurn(1, zero), 1, 1, { inputTokens: 1, outputTokens: 1 })
    expect(turnCharge(state, {
      uncachedInputTokens: 3, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 4,
    })).toEqual({ kind: 'charge', tokensIn: 8, tokensOut: 2, costMicros: 0 })
    const feeOnly = noteSample(beginTurn(1, zero), 1, 1, { inputTokens: 0, outputTokens: 0, costUsd: 0.000004 })
    expect(turnCharge(feeOnly, zero)).toEqual({ kind: 'charge', tokensIn: 0, tokensOut: 0, costMicros: 4 })
  })

  it('records nothing for an empty, invalid, regressed, or overflowing turn', () => {
    expect(turnCharge(beginTurn(1, zero), zero)).toEqual({ kind: 'empty' })
    const invalid = noteSample(beginTurn(1, zero), 1, 1, { inputTokens: 1, outputTokens: 1, costUsd: Number.NaN })
    expect(turnCharge(invalid, { ...zero, uncachedInputTokens: 1 })).toEqual({ kind: 'invalid' })
    expect(turnCharge(beginTurn(1, { ...zero, uncachedInputTokens: 5 }), zero)).toEqual({ kind: 'regressed' })
    expect(turnCharge(beginTurn(1, zero), { ...zero, uncachedInputTokens: Number.NaN })).toEqual({ kind: 'regressed' })
    const half = Math.floor(Number.MAX_SAFE_INTEGER / 2)
    expect(turnCharge(beginTurn(1, zero), {
      uncachedInputTokens: half, outputTokens: 0, cacheReadTokens: half, cacheWriteTokens: half,
    })).toEqual({ kind: 'regressed' })
    const left = noteSample(beginTurn(1, zero), 1, 1, { inputTokens: 1, outputTokens: 0, costUsd: 4e9 })
    const right = noteSample(left, 1, 2, { inputTokens: 1, outputTokens: 0, costUsd: 6e9 })
    expect(turnCharge(right, { ...zero, uncachedInputTokens: 2 })).toEqual({ kind: 'invalid' })
  })
})
