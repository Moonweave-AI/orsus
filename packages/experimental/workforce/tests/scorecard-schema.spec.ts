import { describe, expect, it } from 'vitest'
import { ScorecardId, scorecardId, scorecardSchema } from '../src/index.ts'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'

const base = {
  id: 'r:1', residentId: 'r', periodIndex: 1, label: '2026-01-01..2026-01-14', window: { from: 0, to: 1 },
  metrics: [{ metric: 'utilization', status: 'met', value: 2, sample: 1, limit: 1 }, { metric: 'peerFeedback', status: 'no-data', sample: 0, limit: 0.5 }],
  outcome: 'meets', computedAt: 5, applied: true, improvement: 'none',
}

describe('scorecard schema', () => {
  it('accepts a stored card and brands its ids', () => {
    expect(scorecardSchema.parse(base)).toEqual(base)
    expect(ScorecardId('a')).toBe('a')
    expect(scorecardId(ResidentId('r'), 3)).toBe('r:3')
  })

  it.each<[string, Record<string, unknown>]>([
    ['an unknown metric', { metrics: [{ metric: 'mood', status: 'met', sample: 1, limit: 1 }] }],
    ['an unknown status', { metrics: [{ metric: 'utilization', status: 'fine', sample: 1, limit: 1 }] }],
    ['a negative value', { metrics: [{ metric: 'utilization', status: 'met', value: -1, sample: 1, limit: 1 }] }],
    ['a fractional sample', { metrics: [{ metric: 'utilization', status: 'met', sample: 0.5, limit: 1 }] }],
    ['a negative period', { periodIndex: -1 }],
    ['a blank label', { label: '' }],
    ['an unknown outcome', { outcome: 'great' }],
    ['an unknown effect', { improvement: 'fired' }],
    ['a missing applied flag', { applied: undefined }],
  ])('rejects %s', (_name, patch) => {
    expect(scorecardSchema.safeParse({ ...base, ...patch }).success).toBe(false)
  })
})
