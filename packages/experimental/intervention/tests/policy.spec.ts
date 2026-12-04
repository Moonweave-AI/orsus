import { describe, expect, it } from 'vitest'
import { Config, resolveInterventionSpec } from '../src/config.ts'
import { acceptanceProbability, applyVerdict, decide, interruptionCost, usesChannels, verdictWeight } from '../src/policy.ts'
import { resident } from './harness.ts'

const config = Config({})
const withConfig = (patch: Partial<typeof config>) => Object.assign({}, config, patch)

describe('acceptanceProbability', () => {
  it('starts at the prior and follows the ratings', () => {
    const none = { accepts: 0, dismisses: 0, snoozes: 0, notUseful: 0 }
    expect(acceptanceProbability(none, config)).toBe(0.5)
    expect(acceptanceProbability({ ...none, accepts: 4 }, config)).toBe(0.75)
    expect(acceptanceProbability({ ...none, dismisses: 2, snoozes: 4, notUseful: 2 }, config)).toBe(0.2)
    expect(acceptanceProbability(none, { acceptancePrior: 0.7, acceptancePriorWeight: 0 })).toBe(0.7)
  })
})

describe('interruptionCost', () => {
  it('weights each term', () => {
    const cost = interruptionCost({ inQuietHours: true, inFocusBlock: true, spentToday: 2, boundaryCost: 0.1, acceptance: 0.25 }, config)
    expect(cost.quietHours).toBe(0.4)
    expect(cost.focus).toBe(0.3)
    expect(cost.spent).toBe(0.08)
    expect(cost.acceptance).toBeCloseTo(0.225, 5)
    expect(cost.total).toBeCloseTo(1.105, 5)
  })
})

describe('decide', () => {
  const calm = { inQuietHours: false, inFocusBlock: false, spentToday: 0, boundaryCost: 0, acceptance: 1 }
  const input = { signal: { value: 1, urgency: 1, confidence: 0.5 }, situation: calm, threshold: 0.3, now: 0, nextDigestAt: 100 }

  it('requires the score to exceed the threshold, not equal it', () => {
    expect(decide(input, config).action).toBe('deliver')
    expect(decide({ ...input, threshold: 0.5 }, config)).toMatchObject({ action: 'digest', reason: 'below-threshold', score: 0.5 })
  })

  it('checks the budget after the score', () => {
    expect(decide({ ...input, situation: { ...calm, spentToday: 6 } }, withConfig({ sentCost: 0 }))).toMatchObject({ action: 'digest', reason: 'budget-exhausted' })
    expect(decide({ ...input, situation: { ...calm, spentToday: 6 } }, withConfig({ sentCost: 0, dailyInterruptions: 0 })).reason).toBe('budget-exhausted')
  })

  it('drops what has no signal or cannot wait', () => {
    expect(decide({ ...input, signal: { value: 0.1, urgency: 0.1, confidence: 0.1 } }, config)).toMatchObject({ action: 'drop', reason: 'low-signal' })
    expect(decide({ ...input, threshold: 0.9, deadline: 100 }, config)).toMatchObject({ action: 'drop', reason: 'deadline-before-digest' })
    expect(decide({ ...input, threshold: 0.9, deadline: 101 }, config).action).toBe('digest')
  })
})

describe('applyVerdict', () => {
  const record = { resident, agendaClass: 'other' as const, threshold: 0.2, accepts: 0, dismisses: 0, snoozes: 0, notUseful: 0, updatedAt: 1 }
  const bounds = { thresholdMin: 0.1, thresholdMax: 0.3, thresholdStep: 0.05 }

  it('moves by at most one step and stays in bounds', () => {
    for (const verdict of ['accept', 'dismiss', 'snooze', 'not-useful'] as const) {
      const moved = applyVerdict(record, verdict, bounds, 9)
      expect(Math.abs(moved.threshold - record.threshold)).toBeLessThanOrEqual(0.05 + 1e-9)
      expect(moved.updatedAt).toBe(9)
    }
    expect(verdictWeight('accept')).toBe(-1)
    expect(applyVerdict({ ...record, threshold: 0.3 }, 'not-useful', bounds, 9).threshold).toBe(0.3)
    expect(applyVerdict({ ...record, threshold: 0.1 }, 'accept', bounds, 9).threshold).toBe(0.1)
  })
})

describe('usesChannels', () => {
  it('needs threads, urgency, an absent human, and quiet hours that allow it', () => {
    const base = { channelThreads: ['t'], channelMinUrgency: 0.8, quietOverrideUrgency: 0.95 }
    expect(usesChannels(0.9, false, 'away', base)).toBe(true)
    expect(usesChannels(0.9, false, 'unknown', base)).toBe(true)
    expect(usesChannels(0.9, false, 'active', base)).toBe(false)
    expect(usesChannels(0.7, false, 'away', base)).toBe(false)
    expect(usesChannels(0.9, false, 'away', { ...base, channelThreads: [] })).toBe(false)
    expect(usesChannels(0.9, true, 'away', base)).toBe(false)
    expect(usesChannels(0.95, true, 'away', base)).toBe(true)
  })
})

describe('resolveInterventionSpec', () => {
  it('accepts the defaults', () => {
    expect(resolveInterventionSpec(config)).toBe(config)
  })

  it.each([
    ['a non-canonical time zone', { timeZone: 'utc' }, /canonical/u],
    ['no digest time', { digestTimes: [] }, /at least one/u],
    ['a repeated digest time', { digestTimes: ['08:00', '08:00'] }, /repeats/u],
    ['thresholds out of order', { thresholdMin: 0.6 }, /exceeds thresholdMax/u],
    ['a base threshold outside the range', { baseThreshold: 0.7 }, /outside/u],
    ['channel urgencies out of order', { channelMinUrgency: 0.99 }, /exceeds quietOverrideUrgency/u],
  ])('rejects %s', (_name, patch, message) => {
    expect(() => resolveInterventionSpec(withConfig(patch))).toThrow(message)
  })

  it('rejects malformed values at the loader schema', () => {
    expect(() => Config({ digestTimes: ['8am'] })).toThrow()
    expect(() => Config({ quietHours: [{ start: '25:00', end: '07:00' }] })).toThrow()
    expect(() => Config({ acceptancePrior: 2 })).toThrow()
  })
})
