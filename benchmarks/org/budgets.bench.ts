/** Checks of the organization benchmarks' own budget data, statistics, and failure reporting. */

import { describe, expect, it } from 'vitest'
import { CI_TIME_SCALE, PERFORMANCE_BUDGET_HEADROOM } from '../support/calibration.ts'
import { deriveOrgBudgets, ORG_BUDGETS, ORG_EXPECTATIONS, type OrgExpectations } from './budgets.ts'
import { median, nearestRank, seededRandom, summarizeLatencies, tenths } from './stats.ts'
import { OrgBenchmarkError, requireAtLeast, requireAtMost, runOrgWorker } from './suite.ts'

function reject(action: () => unknown, code: OrgBenchmarkError['code']): void {
  try {
    action()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(OrgBenchmarkError)
    expect((error as OrgBenchmarkError).code).toBe(code)
    return
  }
  throw new Error(`expected an OrgBenchmarkError ${code}`)
}

function expectations(patch: (base: OrgExpectations) => OrgExpectations): OrgExpectations {
  return patch(ORG_EXPECTATIONS)
}

describe('organization benchmark budgets', () => {
  it('derives scaled durations, a scaled throughput floor, and unscaled ratios', () => {
    expect(ORG_BUDGETS.admission.p50Ms).toBe(Math.ceil(ORG_EXPECTATIONS.admission.p50Ms * CI_TIME_SCALE * PERFORMANCE_BUDGET_HEADROOM))
    expect(ORG_BUDGETS.admission.maxGrowthRatio).toBe(ORG_EXPECTATIONS.admission.maxGrowthRatio)
    expect(ORG_BUDGETS.bus.fanoutSendsPerSecond)
      .toBeLessThanOrEqual(ORG_EXPECTATIONS.bus.fanoutSendsPerSecond / (CI_TIME_SCALE * PERFORMANCE_BUDGET_HEADROOM))
  })

  it('rejects non-positive, non-finite, and inconsistent expectations', () => {
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, admission: { ...base.admission, p50Ms: 0 } }))), 'invalid-budget')
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, admission: { ...base.admission, p95Ms: Number.NaN } }))), 'invalid-budget')
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, admission: { ...base.admission, p50Ms: 9, p95Ms: 3 } }))), 'invalid-budget')
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, admission: { ...base.admission, maxGrowthRatio: 0.5 } }))), 'invalid-budget')
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, heartbeat: { cpuMsPerThousandBeats: -1 } }))), 'invalid-budget')
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, bus: { ...base.bus, fanoutSendsPerSecond: Infinity } }))), 'invalid-budget')
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, bus: { ...base.bus, rejectP95Ms: 0 } }))), 'invalid-budget')
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, bus: { ...base.bus, chainP95Ms: -2 } }))), 'invalid-budget')
    reject(() => deriveOrgBudgets(expectations(base => ({ ...base, bus: { ...base.bus, maxGrowthRatio: 0 } }))), 'invalid-budget')
  })

  it('fails a median beyond its limit and passes one on it', () => {
    requireAtMost('latency', 5, 5)
    requireAtLeast('throughput', 5, 5)
    reject(() => requireAtMost('latency', 5.1, 5), 'budget-exceeded')
    reject(() => requireAtMost('latency', Number.NaN, 5), 'budget-exceeded')
    reject(() => requireAtLeast('throughput', 4.9, 5), 'budget-exceeded')
    reject(() => requireAtLeast('throughput', Number.NaN, 5), 'budget-exceeded')
  })

  it('rejects synthetic regressions of each measured quantity', () => {
    const admission = ORG_BUDGETS.admission
    reject(() => requireAtMost('p95', admission.p95Ms * 3, admission.p95Ms), 'budget-exceeded')
    reject(() => requireAtMost('growth', admission.maxGrowthRatio * 2, admission.maxGrowthRatio), 'budget-exceeded')
    reject(() => requireAtMost('cpu', ORG_BUDGETS.heartbeat.cpuMsPerThousandBeats * 4, ORG_BUDGETS.heartbeat.cpuMsPerThousandBeats), 'budget-exceeded')
    reject(() => requireAtLeast('sends', ORG_BUDGETS.bus.fanoutSendsPerSecond / 4, ORG_BUDGETS.bus.fanoutSendsPerSecond), 'budget-exceeded')
  })
})

describe('organization benchmark statistics', () => {
  it('computes nearest-rank percentiles and medians', () => {
    const series = Array.from({ length: 100 }, (_, index) => 100 - index)
    expect(summarizeLatencies(series)).toEqual({ count: 100, p50: 50, p95: 95, max: 100 })
    expect(summarizeLatencies([7])).toEqual({ count: 1, p50: 7, p95: 7, max: 7 })
    expect(nearestRank([1, 2, 3], 0.01)).toBe(1)
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 2, 3])).toBe(3)
    expect(tenths(1.26)).toBe(1.3)
  })

  it('rejects an empty series', () => {
    expect(() => summarizeLatencies([])).toThrow(RangeError)
    expect(() => median([])).toThrow(RangeError)
  })

  it('draws a repeatable sequence from one seed and a different one from another', () => {
    const first = seededRandom(1)
    const second = seededRandom(1)
    const other = seededRandom(2)
    const left = Array.from({ length: 5 }, () => first())
    expect(Array.from({ length: 5 }, () => second())).toEqual(left)
    expect(Array.from({ length: 5 }, () => other())).not.toEqual(left)
    expect(left.every(value => value >= 0 && value < 1)).toBe(true)
  })
})

describe('organization benchmark workers', () => {
  it('reports a worker that cannot start with its exit status and stderr', async () => {
    try {
      await runOrgWorker('missing')
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(OrgBenchmarkError)
      expect((error as OrgBenchmarkError).code).toBe('worker-failed')
      expect((error as OrgBenchmarkError).message).toContain('missing worker failed: exit=1')
      return
    }
    throw new Error('expected a worker failure')
  })
})
