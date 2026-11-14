import { describe, expect, it } from 'vitest'
import { assertWindow, compareSides, scoreWindows } from '../src/experiments-compare.ts'
import type { SideScore } from '../src/experiments-compare.ts'
import { SCORECARD_METRICS } from '../src/scorecard-types.ts'
import type { MetricResult, ScorecardMetric } from '../src/scorecard-types.ts'

function reading(
  metric: ScorecardMetric,
  status: MetricResult['status'],
  value: number | undefined,
  sample: number,
): MetricResult {
  return { metric, status, ...(value === undefined ? {} : { value }), sample, limit: 1 }
}

function sides(values: Partial<Record<ScorecardMetric, number>>, sample = 4): SideScore[] {
  return SCORECARD_METRICS.map((metric) => {
    const value = values[metric]
    return { metric, ...(value === undefined ? {} : { value, sample }) }
  })
}

function filled(value: number, overrides: Partial<Record<ScorecardMetric, number>> = {}): SideScore[] {
  const values: Partial<Record<ScorecardMetric, number>> = {}
  for (const metric of SCORECARD_METRICS) values[metric] = overrides[metric] ?? value
  return sides(values)
}

describe('scorecard window comparison', () => {
  it('rejects a measured reading with a bad value or sample and ignores missing data', () => {
    expect(() => { assertWindow([reading('firstPassAcceptance', 'no-data', undefined, 0)]) }).not.toThrow()
    expect(() => { assertWindow([reading('safetyEvents', 'no-source', undefined, 0)]) }).not.toThrow()
    expect(() => { assertWindow([reading('firstPassAcceptance', 'met', undefined, 1)]) }).toThrow(/firstPassAcceptance/)
    expect(() => { assertWindow([reading('costPerAcceptedTask', 'met', Number.NaN, 1)]) }).toThrow(/costPerAcceptedTask/)
    expect(() => { assertWindow([reading('deadlineAdherence', 'missed', -1, 1)]) }).toThrow(/deadlineAdherence/)
    expect(() => { assertWindow([reading('usefulProactive', 'met', 1, 1.5)]) }).toThrow(/usefulProactive/)
    expect(() => { assertWindow([reading('peerFeedback', 'missed', 1, -1)]) }).toThrow(/peerFeedback/)
    expect(() => { assertWindow([reading('utilization', 'met', 1, 2), reading('safetyEvents', 'missed', 0, 0)]) }).not.toThrow()
  })

  it('sums safety, weights other metrics by sample, and leaves an empty rate unmeasured', () => {
    const safety = scoreWindows([
      [reading('safetyEvents', 'met', 1, 0)],
      [reading('safetyEvents', 'missed', 2, 4)],
    ])
    expect(safety.find(item => item.metric === 'safetyEvents')).toMatchObject({ value: 3, sample: 4 })
    const weighted = scoreWindows([
      [reading('firstPassAcceptance', 'met', 1, 1), reading('utilization', 'missed', 0, 0)],
      [reading('firstPassAcceptance', 'met', 3, 3)],
    ])
    expect(weighted.find(item => item.metric === 'firstPassAcceptance')).toMatchObject({ value: 2.5, sample: 4 })
    expect(weighted.find(item => item.metric === 'utilization')).toMatchObject({ value: 0, sample: 0 })
    const unmeasured = scoreWindows([
      [reading('deadlineAdherence', 'met', 1, 0), reading('costPerAcceptedTask', 'no-data', undefined, 0)],
      [reading('firstPassAcceptance', 'met', undefined, 1)],
    ])
    expect(unmeasured.find(item => item.metric === 'deadlineAdherence')?.value).toBeUndefined()
    expect(unmeasured.find(item => item.metric === 'costPerAcceptedTask')?.value).toBeUndefined()
    expect(unmeasured.find(item => item.metric === 'firstPassAcceptance')?.value).toBeUndefined()
    expect(unmeasured.find(item => item.metric === 'utilization')?.value).toBeUndefined()
    const mixed = scoreWindows([
      [reading('peerFeedback', 'met', 0.2, 0)],
      [reading('peerFeedback', 'missed', 0.8, 2)],
    ])
    expect(mixed.find(item => item.metric === 'peerFeedback')).toMatchObject({ value: 0.8, sample: 2 })
    const partial = scoreWindows([[reading('usefulProactive', 'met', 0.5, 2)]])
    expect(partial.find(item => item.metric === 'usefulProactive')).toMatchObject({ value: 0.5, sample: 2 })
    expect(partial.find(item => item.metric === 'safetyEvents')?.value).toBeUndefined()
  })

  it('keeps the side that wins more metrics and restores the start when the sample cannot decide', () => {
    expect(compareSides(filled(0.5), filled(0.5), 2)).toMatchObject({ comparison: 'tie', kept: 'baseline' })
    expect(compareSides(filled(1, { firstPassAcceptance: 0.9 }), filled(1, { firstPassAcceptance: 0.1 }), 2).kept).toBe('a')
    expect(compareSides(filled(1, { firstPassAcceptance: 0.1 }), filled(1, { firstPassAcceptance: 0.9 }), 2).kept).toBe('b')
    expect(compareSides(filled(1, { costPerAcceptedTask: 1 }), filled(1, { costPerAcceptedTask: 9 }), 2).kept).toBe('a')
    expect(compareSides(filled(1, { costPerAcceptedTask: 9 }), filled(1, { costPerAcceptedTask: 1 }), 2).kept).toBe('b')
    const splitA = sides({ firstPassAcceptance: 0.9, costPerAcceptedTask: 9, safetyEvents: 0 })
    const splitB = sides({ firstPassAcceptance: 0.1, costPerAcceptedTask: 1, safetyEvents: 4 })
    expect(compareSides(splitA, splitB, 2)).toMatchObject({ comparison: 'winner', kept: 'a' })
    expect(compareSides(splitB, splitA, 2)).toMatchObject({ comparison: 'winner', kept: 'b' })
    expect(compareSides([], [], 2).comparison).toBe('inconclusive')
    const oneSided = compareSides(sides({ utilization: 1 }), [], 2)
    expect(oneSided.comparison).toBe('inconclusive')
    expect(oneSided.metrics.find(item => item.metric === 'utilization')).toEqual({
      metric: 'utilization', a: 1, aSample: 4,
    })
    expect(oneSided.reason).toBe('no metric was measured for both versions')
    const short = compareSides(sides({ firstPassAcceptance: 1 }, 1), sides({ firstPassAcceptance: 0 }, 1), 2)
    expect(short).toMatchObject({ comparison: 'inconclusive', kept: 'baseline' })
    expect(short.reason).toBe('no metric reached 2 observations on both versions')
    expect(short.metrics.find(item => item.metric === 'firstPassAcceptance')).toEqual({
      metric: 'firstPassAcceptance', a: 1, b: 0, aSample: 1, bSample: 1,
    })
    const uncounted = compareSides(
      [{ metric: 'firstPassAcceptance', value: 1 }],
      [{ metric: 'firstPassAcceptance', value: 0, sample: 0 }],
      1,
    )
    expect(uncounted.reason).toBe('no metric reached 1 observations on both versions')
  })
})
