/**
 * Isolated worker: runs the production heartbeat source for 24 residents over 24 simulated hours, registered with
 * the production duty service. The idle phase gives every agenda zero items and reports the cost and the number of
 * triage turns and thread opens, which must both be zero. The control phase gives one resident an agenda item every
 * beat, which must reach triage, so a zero count in the idle phase cannot come from a dead counter.
 */

import { performance } from 'node:perf_hooks'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createDutyHeartbeatSource, type AgendaProvider, type HeartbeatLedger } from '@moonweaveai/cantilune-experimental-duty'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { createResidents, mountDutyHost } from './duty-host.ts'
import { seededRandom, tenths } from './stats.ts'
import { HEARTBEAT_HOURS, HEARTBEAT_RESIDENT_COUNT, HEARTBEAT_SEED } from './workload.ts'

/** Settings of the heartbeat source; the duty plugin defaults. */
const MINUTES = 30
const JITTER_MINUTES = 5
/** Event-loop turns that let an emitted trigger reach the triage service. */
const SETTLE_TURNS = 20

/** Counters of one phase. */
export interface HeartbeatPhaseReport {
  /** Beats whose agenda was empty and were recorded as no-ops. */
  readonly emptyBeats: number
  /** Events the source emitted to the admission pipeline. */
  readonly emitted: number
  /** Beats the source could not evaluate. */
  readonly failedBeats: number
  /** Triage turn requests, each of which would call a model. */
  readonly triageTurns: number
  /** Resident work threads opened. */
  readonly threadOpens: number
  /** Admission ledger records written for the residents. */
  readonly ledgerRecords: number
  readonly wallMs: number
  readonly cpuMs: number
}

/** Both phases of one isolated sample. */
export interface HeartbeatWorkerReport {
  readonly residents: number
  readonly idle: HeartbeatPhaseReport
  readonly control: HeartbeatPhaseReport
}

async function phase(agendaFor: (resident: ResidentId) => number): Promise<HeartbeatPhaseReport> {
  const ids = Array.from({ length: HEARTBEAT_RESIDENT_COUNT }, (_, index) => `resident-${index}`)
  const host = await mountDutyHost(createResidents({ ids, triggerKinds: ['heartbeat'] }), { maxConcurrentThreads: 4 })
  try {
    let emptyBeats = 0
    let emitted = 0
    let failedBeats = 0
    const ledger: HeartbeatLedger = { recordNoop: () => { emptyBeats += 1; return Promise.resolve() } }
    const providers: readonly AgendaProvider[] = ['commitments', 'deadlines', 'bus'].map(name => ({
      name,
      collect: (resident, now) => Array.from({ length: name === 'deadlines' ? agendaFor(resident) : 0 }, (_, item) => ({
        kind: 'deadline', summary: `Synthetic deadline ${item}`, dueAt: now.toISOString(),
      })),
    }))
    const random = seededRandom(HEARTBEAT_SEED)
    const source = createDutyHeartbeatSource({
      clock: host.clock,
      residents: () => host.ctx.residents.list().map(view => view.id),
      providers,
      ledger,
      minutes: MINUTES,
      jitterMinutes: JITTER_MINUTES,
      random,
      onError: () => { failedBeats += 1 },
    })
    const counting = { ...source, start: (emit: Parameters<typeof source.start>[0]) => source.start((event) => { emitted += 1; emit(event) }) }
    const cpuStarted = process.cpuUsage()
    const started = performance.now()
    const dispose = host.ctx.duties.registerSource(counting)
    await host.clock.advance(HEARTBEAT_HOURS * 3_600_000)
    for (let turn = 0; turn < SETTLE_TURNS; turn += 1) await nextTurn()
    const wallMs = performance.now() - started
    const cpu = process.cpuUsage(cpuStarted)
    dispose()
    let ledgerRecords = 0
    for (const id of ids) ledgerRecords += (await host.ctx.duties.ledger(ResidentId(id), { limit: 1_000_000 })).length
    return {
      emptyBeats,
      emitted,
      failedBeats,
      triageTurns: host.counters.triageTurns,
      threadOpens: host.counters.threadOpens,
      ledgerRecords,
      wallMs: tenths(wallMs),
      cpuMs: tenths((cpu.user + cpu.system) / 1000),
    }
  } finally {
    await host.dispose()
  }
}

assertBuiltBenchmarkRuntime(import.meta.url, {
  '@moonweaveai/cantilune-experimental-duty': import.meta.resolve('@moonweaveai/cantilune-experimental-duty'),
})
const idle = await phase(() => 0)
const control = await phase(resident => resident === 'resident-0' ? 1 : 0)
console.log(JSON.stringify({ residents: HEARTBEAT_RESIDENT_COUNT, idle, control } satisfies HeartbeatWorkerReport))
