/**
 * Isolated worker: delivers 1,000 synthetic trigger events through the production duty admission pipeline
 * (normalize, route, rule filter, triage, admission checks, execution, ledger write) and reports per-event latency.
 */

import { performance } from 'node:perf_hooks'
import { TriggerEventId, type AdmissionDecision, type TriggerEvent } from '@moonweaveai/cantilune-experimental-duty'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import { createResidents, mountDutyHost } from './duty-host.ts'
import { summarizeLatencies, tenths, type LatencySummary } from './stats.ts'
import { ADMISSION_EVENT_COUNT, ADMISSION_RESIDENT_COUNT, EVENT_SPACING_MS, GROWTH_WINDOW, QUIET_HOURS, REPEAT_SPACING_MS } from './workload.ts'

/** Outcome counts keyed by decision, or by drop reason for dropped events. */
export type AdmissionTally = Readonly<Record<string, number>>

/** One isolated sample. */
export interface AdmissionWorkerReport {
  readonly events: number
  readonly latencyMs: LatencySummary
  /** Latency by outcome, keyed like `tally`; reported for diagnosis and not budgeted. */
  readonly latencyByOutcomeMs: Readonly<Record<string, LatencySummary>>
  /** Median of the first {@link GROWTH_WINDOW} deliveries. */
  readonly headMedianMs: number
  /** Median of the last {@link GROWTH_WINDOW} deliveries. */
  readonly tailMedianMs: number
  readonly totalMs: number
  readonly cpuMs: number
  readonly tally: AdmissionTally
  readonly threadOpens: number
  readonly triageTurns: number
}

/**
 * Build the event for one index. Every 25th event has an unrouted kind and every 20th repeats the previous event's
 * resident, topic, and dedupe key; the rest spread over the residents and two topics each.
 * @param index - event position.
 * @param at - fake instant of delivery.
 * @returns the event.
 */
function eventAt(index: number, at: Date): TriggerEvent {
  const base = index % 20 === 19 ? index - 1 : index
  return {
    id: TriggerEventId(`bench-event-${index}`),
    kind: index % 25 === 24 ? 'unrouted' : 'feed',
    origin: { source: 'bench-feed', ref: `item-${index}` },
    trust: index % 3 === 0 ? 'untrusted' : 'internal',
    dedupeKey: `key-${base}`,
    occurredAt: at,
    payload: [{ type: 'text', text: `Synthetic feed item ${index}: ${'detail '.repeat(1 + (index % 9))}` }],
    targets: [ResidentId(`resident-${base % ADMISSION_RESIDENT_COUNT}`)],
    topicHint: `topic-${Math.floor(base / ADMISSION_RESIDENT_COUNT) % 2}`,
  }
}

function outcomeOf(decision: AdmissionDecision): string {
  return decision.decision === 'dropped' ? `dropped:${decision.reason}` : decision.decision
}

function tally(decisions: readonly AdmissionDecision[]): AdmissionTally {
  const counts: Record<string, number> = {}
  for (const decision of decisions) counts[outcomeOf(decision)] = (counts[outcomeOf(decision)] ?? 0) + 1
  return counts
}

function byOutcome(decisions: readonly AdmissionDecision[], latencies: readonly number[]): Record<string, LatencySummary> {
  const groups = new Map<string, number[]>()
  decisions.forEach((decision, index) => {
    const group = groups.get(outcomeOf(decision)) ?? []
    group.push(latencies[index] as number)
    groups.set(outcomeOf(decision), group)
  })
  return Object.fromEntries([...groups].map(([outcome, values]) => [outcome, summarizeLatencies(values)]))
}

async function run(): Promise<AdmissionWorkerReport> {
  const ids = Array.from({ length: ADMISSION_RESIDENT_COUNT }, (_, index) => `resident-${index}`)
  const quiet = new Map([[ids.at(-1) as string, QUIET_HOURS]])
  const host = await mountDutyHost(createResidents({ ids, triggerKinds: ['feed'], quietHours: quiet }), {
    maxConcurrentThreads: 4,
    globalDailyActivationCap: 1_000_000,
  })
  try {
    // Triage verdicts come from a deterministic stub, so no model turn is opened.
    host.ctx.duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: Number(event.id.split('-').at(-1)) % 11 !== 0,
    }))))
    const decisions: AdmissionDecision[] = []
    const latencies: number[] = []
    const cpuStarted = process.cpuUsage()
    const started = performance.now()
    for (let index = 0; index < ADMISSION_EVENT_COUNT; index += 1) {
      await host.clock.advance(index % 20 === 19 ? REPEAT_SPACING_MS : EVENT_SPACING_MS)
      const event = eventAt(index, host.clock.now())
      const begun = performance.now()
      decisions.push(await host.ctx.duties.deliver(event, { deferredRedelivery: 'caller' }))
      latencies.push(performance.now() - begun)
    }
    const totalMs = performance.now() - started
    const cpu = process.cpuUsage(cpuStarted)
    const head = summarizeLatencies(latencies.slice(0, GROWTH_WINDOW)).p50
    const tail = summarizeLatencies(latencies.slice(-GROWTH_WINDOW)).p50
    const summary = summarizeLatencies(latencies)
    return {
      events: decisions.length,
      latencyMs: summary,
      latencyByOutcomeMs: byOutcome(decisions, latencies),
      headMedianMs: head,
      tailMedianMs: tail,
      totalMs: tenths(totalMs),
      cpuMs: tenths((cpu.user + cpu.system) / 1000),
      tally: tally(decisions),
      threadOpens: host.counters.threadOpens,
      triageTurns: host.counters.triageTurns,
    }
  } finally {
    await host.dispose()
  }
}

assertBuiltBenchmarkRuntime(import.meta.url, {
  '@moonweaveai/cantilune-experimental-duty': import.meta.resolve('@moonweaveai/cantilune-experimental-duty'),
})
console.log(JSON.stringify(await run()))
