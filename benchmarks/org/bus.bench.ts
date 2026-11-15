/** Required budgets for agent-bus throughput and latency under its default limits. */

import { describe, expect, it } from 'vitest'
import { recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import type { BusWorkerReport } from './bus.worker.ts'
import { ORG_BUDGETS, ORG_EXPECTATIONS } from './budgets.ts'
import { aggregate, requireAtLeast, requireAtMost, sampleOrgWorker } from './suite.ts'
import { BUS_CHAIN_COUNT, BUS_FANOUT_SENDS, BUS_HOT_PAIR_SENDS } from './workload.ts'

/** The default `perPairMessagesPerHour`; the limit phase must admit exactly this many before rejecting. */
const PAIR_LIMIT = 30
/** Envelopes a chain delivers before the hop-limit escalation (default `maxHop` 6 gives hops 0 to 6). */
const CHAIN_DELIVERED = 7

const CASE: BenchmarkCase = {
  id: 'org/bus',
  measures: `Agent-bus sends with default limits: ${BUS_FANOUT_SENDS} fan-out envelopes, ${BUS_HOT_PAIR_SENDS} sends against the pair limit, ${BUS_CHAIN_COUNT} reply chains to the hop limit.`,
  affects: 'How fast residents can message each other, and what a loop or flood costs the bus before it is stopped.',
}

describe('agent-bus throughput with limits', () => {
  it('stays within its budgets', async () => {
    const reports = await sampleOrgWorker<BusWorkerReport>('bus')
    for (const { fanout, limit, hops } of reports) {
      expect(fanout).toMatchObject({ attempts: BUS_FANOUT_SENDS, delivered: BUS_FANOUT_SENDS, escalated: 0, rejected: {} })
      expect(limit.delivered).toBe(PAIR_LIMIT)
      expect(limit.rejected).toEqual({ 'pair-rate': BUS_HOT_PAIR_SENDS - PAIR_LIMIT })
      expect(hops).toMatchObject({
        attempts: BUS_CHAIN_COUNT * (CHAIN_DELIVERED + 1),
        delivered: BUS_CHAIN_COUNT * CHAIN_DELIVERED,
        escalated: BUS_CHAIN_COUNT,
        rejected: {},
      })
    }
    const sendsPerSecond = aggregate(reports, ({ fanout }) => fanout.delivered / (fanout.wallMs / 1000))
    const fanP95 = aggregate(reports, ({ fanout }) => fanout.latencyMs.p95)
    const rejectP95 = aggregate(reports, ({ limit }) => limit.latencyMs.p95)
    const chainP95 = aggregate(reports, ({ chainMs }) => chainMs.p95)
    const growth = aggregate(reports, ({ fanout }) => fanout.tailMedianMs / fanout.headMedianMs)
    console.log(JSON.stringify({
      benchmark: CASE.id,
      sendsPerSecond, fanP95, rejectP95, chainP95, growthTailOverHead: growth,
      fanMedian: aggregate(reports, ({ fanout }) => fanout.latencyMs.p50),
      expectations: ORG_EXPECTATIONS.bus,
      budgets: ORG_BUDGETS.bus,
    }))
    recordTimings({ ...CASE, id: 'org/bus/limit-rejection' }, {
      'p95 per rejected send': { ms: rejectP95.median, ioShare: 0 },
    }, { 'p95 per rejected send': ORG_BUDGETS.bus.rejectP95Ms })
    recordTimings({ ...CASE, id: 'org/bus/reply-chain' }, {
      'p95 per eight-send chain': { ms: chainP95.median, ioShare: 0 },
    }, { 'p95 per eight-send chain': ORG_BUDGETS.bus.chainP95Ms })
    requireAtLeast('bus fan-out throughput (sends per second)', sendsPerSecond.median, ORG_BUDGETS.bus.fanoutSendsPerSecond)
    requireAtMost('bus rejected-send p95 (ms)', rejectP95.median, ORG_BUDGETS.bus.rejectP95Ms)
    requireAtMost('bus reply-chain p95 (ms)', chainP95.median, ORG_BUDGETS.bus.chainP95Ms)
    requireAtMost('bus fan-out tail/head latency ratio', growth.median, ORG_BUDGETS.bus.maxGrowthRatio)
  })
})
