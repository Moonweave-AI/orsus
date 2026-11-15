/**
 * Reviewed expectations and derived CI budgets of the organization benchmarks. Expectations are reference-machine
 * values from the measurements recorded in the README; CI budgets apply the shared time scale and variance headroom.
 * The data is validated when the module loads, so a malformed edit fails every case that imports it.
 */

import { CI_TIME_SCALE, ciTimeBudget, PERFORMANCE_BUDGET_HEADROOM } from '../support/calibration.ts'
import { OrgBenchmarkError } from './suite.ts'

/** Reference-machine expectations; durations in milliseconds. */
export interface OrgExpectations {
  readonly admission: {
    /** Median per-event delivery latency over 1,000 events. */
    readonly p50Ms: number
    /** 95th-percentile per-event delivery latency over 1,000 events. */
    readonly p95Ms: number
    /** Budget, not an expectation: largest accepted ratio of the last 100 deliveries' median to the first 100 deliveries' median. */
    readonly maxGrowthRatio: number
  }
  readonly heartbeat: {
    /** Process CPU milliseconds per 1,000 empty heartbeats, including their timers. */
    readonly cpuMsPerThousandBeats: number
  }
  readonly bus: {
    /** Delivered envelopes per second in the fan-out phase. */
    readonly fanoutSendsPerSecond: number
    /** 95th-percentile latency of a send rejected by the pair limit. */
    readonly rejectP95Ms: number
    /** 95th-percentile duration of one complete eight-send reply chain. */
    readonly chainP95Ms: number
    /** Budget, not an expectation: largest accepted ratio of the last to the first 200 fan-out sends' median latency. */
    readonly maxGrowthRatio: number
  }
}

/** CI budgets derived from {@link OrgExpectations}. */
export interface OrgBudgets {
  readonly admission: { readonly p50Ms: number; readonly p95Ms: number; readonly maxGrowthRatio: number }
  readonly heartbeat: { readonly cpuMsPerThousandBeats: number }
  readonly bus: {
    /** Floor: the expectation divided by the CI time scale and variance headroom, rounded down. */
    readonly fanoutSendsPerSecond: number
    readonly rejectP95Ms: number
    readonly chainP95Ms: number
    readonly maxGrowthRatio: number
  }
}

/** Reviewed reference-machine expectations. */
export const ORG_EXPECTATIONS: OrgExpectations = {
  admission: { p50Ms: 0.2, p95Ms: 45, maxGrowthRatio: 5 },
  heartbeat: { cpuMsPerThousandBeats: 44 },
  bus: { fanoutSendsPerSecond: 1800, rejectP95Ms: 1.5, chainP95Ms: 12, maxGrowthRatio: 14 },
}

function positive(path: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) throw new OrgBenchmarkError('invalid-budget', `${path} must be a positive finite number, got ${String(value)}`)
}

function ratio(path: string, value: number): void {
  positive(path, value)
  if (value < 1) throw new OrgBenchmarkError('invalid-budget', `${path} is a growth ratio and must be at least 1, got ${String(value)}`)
}

/**
 * Validate expectations and derive CI budgets.
 * @param expectations - reference-machine values.
 * @returns budgets: durations scaled by {@link ciTimeBudget}, the throughput floor divided by the same factors,
 *   and growth ratios unchanged because they are dimensionless.
 * @throws OrgBenchmarkError `invalid-budget` when a value is not a positive finite number, a growth ratio is below 1,
 *   or the 95th percentile is below the median.
 */
export function deriveOrgBudgets(expectations: OrgExpectations): OrgBudgets {
  const { admission, heartbeat, bus } = expectations
  positive('admission.p50Ms', admission.p50Ms)
  positive('admission.p95Ms', admission.p95Ms)
  if (admission.p95Ms < admission.p50Ms) throw new OrgBenchmarkError('invalid-budget', 'admission.p95Ms must not be below admission.p50Ms')
  ratio('admission.maxGrowthRatio', admission.maxGrowthRatio)
  positive('heartbeat.cpuMsPerThousandBeats', heartbeat.cpuMsPerThousandBeats)
  positive('bus.fanoutSendsPerSecond', bus.fanoutSendsPerSecond)
  positive('bus.rejectP95Ms', bus.rejectP95Ms)
  positive('bus.chainP95Ms', bus.chainP95Ms)
  ratio('bus.maxGrowthRatio', bus.maxGrowthRatio)
  return {
    admission: { p50Ms: ciTimeBudget(admission.p50Ms), p95Ms: ciTimeBudget(admission.p95Ms), maxGrowthRatio: admission.maxGrowthRatio },
    heartbeat: { cpuMsPerThousandBeats: ciTimeBudget(heartbeat.cpuMsPerThousandBeats) },
    bus: {
      fanoutSendsPerSecond: Math.max(1, Math.floor(bus.fanoutSendsPerSecond / (CI_TIME_SCALE * PERFORMANCE_BUDGET_HEADROOM))),
      rejectP95Ms: ciTimeBudget(bus.rejectP95Ms),
      chainP95Ms: ciTimeBudget(bus.chainP95Ms),
      maxGrowthRatio: bus.maxGrowthRatio,
    },
  }
}

/** CI budgets enforced by the cases. */
export const ORG_BUDGETS: OrgBudgets = deriveOrgBudgets(ORG_EXPECTATIONS)
