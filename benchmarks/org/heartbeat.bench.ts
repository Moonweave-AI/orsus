/** Required cost bound for idle resident heartbeats: no model call and bounded CPU for empty agendas. */

import { describe, expect, it } from 'vitest'
import { recordTimings, type BenchmarkCase } from '../support/scaling-report.ts'
import type { HeartbeatWorkerReport } from './heartbeat.worker.ts'
import { ORG_BUDGETS, ORG_EXPECTATIONS } from './budgets.ts'
import { aggregate, requireAtMost, sampleOrgWorker } from './suite.ts'
import { HEARTBEAT_HOURS, HEARTBEAT_RESIDENT_COUNT } from './workload.ts'

const CASE: BenchmarkCase = {
  id: 'org/heartbeat/idle',
  measures: `CPU time of ${HEARTBEAT_RESIDENT_COUNT} residents' heartbeats over ${HEARTBEAT_HOURS} simulated hours with empty agendas, through the duty service.`,
  affects: 'What an organization of idle residents costs to keep running: zero model calls and a small CPU share.',
}

describe('idle heartbeat cost', () => {
  it('makes no model call and stays within its CPU budget', async () => {
    const reports = await sampleOrgWorker<HeartbeatWorkerReport>('heartbeat')
    for (const { idle, control, residents } of reports) {
      expect(residents).toBe(HEARTBEAT_RESIDENT_COUNT)
      // Idle phase: every beat was a recorded no-op that never reached admission, triage, or a thread.
      expect(idle.failedBeats).toBe(0)
      expect(idle.emptyBeats).toBeGreaterThan(HEARTBEAT_RESIDENT_COUNT * HEARTBEAT_HOURS)
      expect(idle.emitted).toBe(0)
      expect(idle.triageTurns).toBe(0)
      expect(idle.threadOpens).toBe(0)
      expect(idle.ledgerRecords).toBe(0)
      // Control phase: the same source with one non-empty agenda reaches triage, so the counters are live.
      expect(control.failedBeats).toBe(0)
      expect(control.emitted).toBeGreaterThan(0)
      expect(control.triageTurns).toBeGreaterThan(0)
      expect(control.emptyBeats).toBeLessThan(idle.emptyBeats)
    }
    const perThousand = aggregate(reports, ({ idle }) => idle.cpuMs / idle.emptyBeats * 1000)
    const idleWall = aggregate(reports, ({ idle }) => idle.wallMs)
    const beats = reports[0]?.idle.emptyBeats ?? 0
    console.log(JSON.stringify({
      benchmark: CASE.id,
      beats,
      controlEmitted: reports[0]?.control.emitted,
      controlTriageTurns: reports[0]?.control.triageTurns,
      cpuMsPerThousandBeats: perThousand,
      idleWallMs: idleWall,
      expectationsMs: ORG_EXPECTATIONS.heartbeat,
      budgets: ORG_BUDGETS.heartbeat,
    }))
    recordTimings(CASE, {
      'cpu per 1,000 empty beats': { ms: perThousand.median, cpuMs: perThousand.median },
    }, { 'cpu per 1,000 empty beats': ORG_BUDGETS.heartbeat.cpuMsPerThousandBeats })
    requireAtMost('idle heartbeat CPU per 1,000 beats (ms)', perThousand.median, ORG_BUDGETS.heartbeat.cpuMsPerThousandBeats)
  })
})
