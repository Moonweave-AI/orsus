/** Scorecard test host: the workforce harness plus a scorecard provider with scriptable metric sources. */

import type { WorkforceService } from '../src/index.ts'
import type { Clock } from '@moonweaveai/dsh-util-time'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import {
  SCORECARD_METRICS, ScorecardProvider, scorecardDomainSpec,
  type MetricReading, type ScorecardLimits, type ScorecardMetric, type ScorecardProviderOptions,
} from '../src/index.ts'
import { activeResident, setup, type Harness, type SetupOptions } from './harness.ts'

export const PERIOD_MS = 14 * 86_400_000

export const LIMITS: ScorecardLimits = {
  periodDays: 14,
  checkMinutes: 60,
  minMissedMetrics: 2,
  improvementPeriods: 2,
  sourceTimeoutSeconds: 30,
  minFirstPassAcceptance: 0.6,
  maxCostPerAcceptedTaskUsd: 5,
  minDeadlineAdherence: 0.7,
  minUsefulProactiveRate: 0.6,
  minPeerFeedback: 0.5,
  maxSafetyEvents: 0,
  minWeeklyActivations: 1,
}

/** Readings that meet every limit. */
export const GOOD: Readonly<Record<ScorecardMetric, MetricReading>> = {
  firstPassAcceptance: { value: 0.9, sample: 10 },
  costPerAcceptedTask: { value: 1, sample: 10 },
  deadlineAdherence: { value: 0.9, sample: 10 },
  usefulProactive: { value: 0.9, sample: 10 },
  peerFeedback: { value: 0.9, sample: 4 },
  safetyEvents: { value: 0, sample: 1 },
  utilization: { value: 5, sample: 2 },
}

/** Readings that miss the acceptance, deadline, and cost limits. */
export const BAD: Readonly<Record<ScorecardMetric, MetricReading>> = {
  ...GOOD,
  firstPassAcceptance: { value: 0.2, sample: 10 },
  deadlineAdherence: { value: 0.1, sample: 10 },
  costPerAcceptedTask: { value: 9, sample: 10 },
}

export interface ScorecardHarness extends Harness {
  readonly scorecards: ScorecardProvider
  readonly scorecardDomain: Domain<typeof scorecardDomainSpec>
  /** Readings per resident; `default` serves residents without their own. */
  readonly readings: {
    default: Partial<Record<ScorecardMetric, MetricReading>>
    byResident: Map<string, Partial<Record<ScorecardMetric, MetricReading>>>
    /** Metric whose source throws, per resident. */
    failing: Map<string, ScorecardMetric>
  }
  readonly options: ScorecardProviderOptions
}

export async function scorecardSetup(
  overrides: Partial<ScorecardLimits> = {},
  setupOptions: SetupOptions = {},
  register = true,
  timer = false,
): Promise<ScorecardHarness> {
  const h = await setup({ ...setupOptions, limits: { maxHiresPerWeek: 20, ...setupOptions.limits } })
  const scorecardDomain = await h.ctx.storageDomain.open(scorecardDomainSpec)
  const readings: ScorecardHarness['readings'] = { default: { ...GOOD }, byResident: new Map(), failing: new Map() }
  // Without `timer` the routine never fires by itself, so tests call `run` at chosen times.
  const quiet: Clock = {
    now: () => h.clock.now(),
    setTimeout: (callback, delayMs) => h.clock.setTimeout(callback, delayMs),
    clearTimeout: (handle) => { h.clock.clearTimeout(handle) },
    setInterval: () => h.clock.setInterval(() => { /* the routine is driven by explicit runs */ }, 86_400_000),
    clearInterval: (handle) => { h.clock.clearInterval(handle) },
  }
  const options: ScorecardProviderOptions = {
    clock: timer ? h.clock : quiet,
    limits: { ...LIMITS, ...overrides },
    workforce: workforceOf(h),
    logger: { warn: (message) => { h.warnings.push(message) } },
  }
  const scorecards = new ScorecardProvider(scorecardDomain, options)
  if (register) registerSources(scorecards, readings)
  h.ctx.effect(() => async () => {
    await scorecards.close()
    await scorecardDomain.close()
  }, 'scorecard.test')
  return { ...h, scorecards, scorecardDomain, readings, options }
}

/** Move the clock one day past the end of the `n`th full period after the one that contains the start time. */
export async function endOfPeriod(h: Harness, n = 1): Promise<void> {
  const now = h.clock.now().getTime()
  const boundary = (Math.floor(now / PERIOD_MS) + n) * PERIOD_MS
  await h.clock.advanceTo(new Date(boundary + 86_400_000))
}

export { activeResident }

/** Register a source for every metric that serves `readings`. */
export function registerSources(provider: ScorecardProvider, readings: ScorecardHarness['readings']): void {
  for (const metric of SCORECARD_METRICS) {
    provider.registerSource(metric, {
      read: (residentId) => {
        if (readings.failing.get(residentId) === metric) return Promise.reject(new Error(`no reading for ${metric}`))
        return Promise.resolve((readings.byResident.get(residentId) ?? readings.default)[metric] ?? { value: 0, sample: 0 })
      },
    })
  }
}

/** The workforce operations the provider uses, as arrow functions so a test can replace one. */
export function workforceOf(
  h: Harness,
  patch: Partial<Pick<WorkforceService, 'records' | 'review' | 'startImprovement'>> = {},
): Pick<WorkforceService, 'records' | 'review' | 'startImprovement'> {
  return {
    records: () => h.workforce.records(),
    review: (id, period) => h.workforce.review(id, period),
    startImprovement: (id, targets) => h.workforce.startImprovement(id, targets),
    ...patch,
  }
}
