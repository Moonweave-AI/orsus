/** Required budget for duty admission latency over 1,000 synthetic trigger events. */

import { describe, expect, it } from 'vitest'
import { recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import type { AdmissionWorkerReport } from './admission.worker.ts'
import { ORG_BUDGETS, ORG_EXPECTATIONS } from './budgets.ts'
import { aggregate, requireAtMost, sampleOrgWorker } from './suite.ts'
import { ADMISSION_EVENT_COUNT } from './workload.ts'

/**
 * Decision counts every sample must produce. The event mix, resident charters, and clock are fixed, so any other
 * count means the benchmark no longer exercises the same admission branches.
 */
const EXPECTED_TALLY: Readonly<Record<string, number>> = {
  activated: 749,
  deferred: 100,
  'dropped:duplicate': 37,
  'dropped:no-route': 40,
  'dropped:triage-noop': 74,
}

const CASE: BenchmarkCase = {
  id: 'org/admission/1000-events',
  measures: 'Delivery of one trigger event through the duty admission pipeline and its ledger write, over 1,000 events to 8 residents.',
  affects: 'How long a resident waits before a webhook, feed item, or heartbeat reaches its work thread.',
}

describe('duty admission latency', () => {
  it('stays within its budgets over 1,000 events', async () => {
    const reports = await sampleOrgWorker<AdmissionWorkerReport>('admission')
    for (const report of reports) {
      expect(report.events).toBe(ADMISSION_EVENT_COUNT)
      expect(Object.values(report.tally).reduce((sum, count) => sum + count, 0)).toBe(ADMISSION_EVENT_COUNT)
      expect(report.triageTurns).toBe(0)
    }
    const p50 = aggregate(reports, report => report.latencyMs.p50)
    const p95 = aggregate(reports, report => report.latencyMs.p95)
    const max = aggregate(reports, report => report.latencyMs.max)
    const growth = aggregate(reports, report => report.tailMedianMs / report.headMedianMs)
    const cpuMs = aggregate(reports, report => report.cpuMs)
    const totalMs = aggregate(reports, report => report.totalMs)
    console.log(JSON.stringify({
      benchmark: CASE.id,
      tally: reports[0]?.tally,
      latencyByOutcomeMs: reports[0]?.latencyByOutcomeMs,
      threadOpens: reports[0]?.threadOpens,
      p50, p95, max, growthTailOverHead: growth, totalMs, cpuMs,
      expectationsMs: ORG_EXPECTATIONS.admission,
      budgets: ORG_BUDGETS.admission,
    }))
    recordTimings(CASE, {
      'p50 per event': { ms: p50.median, ioShare: 0 },
      'p95 per event': { ms: p95.median, ioShare: 0 },
    }, { 'p50 per event': ORG_BUDGETS.admission.p50Ms, 'p95 per event': ORG_BUDGETS.admission.p95Ms })
    for (const report of reports) expect(report.tally).toEqual(EXPECTED_TALLY)
    requireAtMost('admission p50 (ms)', p50.median, ORG_BUDGETS.admission.p50Ms)
    requireAtMost('admission p95 (ms)', p95.median, ORG_BUDGETS.admission.p95Ms)
    requireAtMost('admission tail/head latency ratio', growth.median, ORG_BUDGETS.admission.maxGrowthRatio)
  })
})
