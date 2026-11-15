/**
 * Scorecard vocabulary: the seven metrics, metric sources, stored cards, and the scorecard service definition.
 * @module @moonweaveai/dsh-experimental-workforce/scorecard-types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import { brandString } from '@moonweaveai/dsh-brand'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import type { ReviewOutcome } from './types.ts'

/** Identifies one scorecard: one resident in one review period. */
export type ScorecardId = Branded<'ScorecardId'>

/**
 * Brand a scorecard id.
 * @param value - id built by {@link scorecardId} or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function ScorecardId(value: string): ScorecardId {
  return brandString<ScorecardId>(value)
}

/**
 * Build the id of the card of one resident for one period. One period has one card, so a repeated run cannot
 * score the same period twice.
 * @param residentId - the scored resident.
 * @param periodIndex - whole review periods since the epoch.
 * @returns the card id.
 */
export function scorecardId(residentId: ResidentId, periodIndex: number): ScorecardId {
  return ScorecardId(`${residentId}:${String(periodIndex)}`)
}

/** Every scored metric, in report order. */
export const SCORECARD_METRICS = [
  'firstPassAcceptance', 'costPerAcceptedTask', 'deadlineAdherence', 'usefulProactive', 'peerFeedback', 'safetyEvents',
  'utilization',
] as const

/**
 * What a card measures: first-pass acceptance rate, cost per accepted task in US dollars, deadline adherence rate,
 * useful-proactive rate, positive share of peer feedback, safety events, and activations per week.
 */
export type ScorecardMetric = (typeof SCORECARD_METRICS)[number]

/** Metrics whose reading is a fraction from 0 to 1. */
export const RATE_METRICS: readonly ScorecardMetric[] = ['firstPassAcceptance', 'deadlineAdherence', 'usefulProactive', 'peerFeedback']

/** Count metrics whose `sample` of 0 is a real reading of 0 rather than missing data. */
export const ZERO_SAMPLE_METRICS: readonly ScorecardMetric[] = ['safetyEvents', 'utilization']

/** The half-open time range a card measures. */
export interface ScorecardWindow {
  /** Epoch milliseconds, inclusive. */
  readonly from: number
  /** Epoch milliseconds, exclusive. */
  readonly to: number
}

/** One measurement of one metric for one resident. */
export interface MetricReading {
  /** The metric value in the unit of {@link ScorecardMetric}. Never negative; a rate is from 0 to 1. */
  readonly value: number
  /**
   * Whole observations behind the value, such as tasks or items. `0` means the window holds no data, except for
   * safety events and utilization, where it reads as the value 0.
   */
  readonly sample: number
}

/** Provider of one metric from the owning subsystem: Space acceptance, budget, duty ledger, inbox, bus, or watchdog. */
export interface MetricSource {
  /**
   * Measure one resident over a window.
   * @param residentId - the resident.
   * @param window - the review period.
   * @returns the reading. A ratio over no observations returns `sample` 0 and counts as no data; safety events and
   * utilization with `sample` 0 count as the value 0.
   */
  read(residentId: ResidentId, window: ScorecardWindow): Promise<MetricReading>
}

/** The verdict of one metric on a card. */
export const METRIC_STATUSES = ['met', 'missed', 'no-data', 'no-source'] as const

/** `no-data` means a ratio had no observations in the window; `no-source` means none is registered. Neither counts as a miss. */
export type MetricStatus = (typeof METRIC_STATUSES)[number]

/** One metric on a card, with the limit it was judged against. */
export interface MetricResult {
  readonly metric: ScorecardMetric
  readonly status: MetricStatus
  /** Present unless `status` is `no-source` or `no-data`. */
  readonly value?: number | undefined
  readonly sample: number
  /** The configured limit: a lower bound for rate metrics and utilization, an upper bound for cost and safety. */
  readonly limit: number
}

/** Whether a metric is judged against a lower or an upper bound. */
export type MetricDirection = 'min' | 'max'

/** What the card did to the resident's lifecycle. */
export const IMPROVEMENT_EFFECTS = ['none', 'started', 'ongoing', 'exhausted', 'recovered'] as const

/**
 * `started` opened an improvement period; `ongoing` and `exhausted` describe a resident still improving, where
 * `exhausted` means the configured number of periods passed without meeting targets, which makes
 * `failed-improvement` offboarding due but does not propose it; `recovered` ended improvement.
 */
export type ImprovementEffect = (typeof IMPROVEMENT_EFFECTS)[number]

/** One stored scorecard. */
export interface Scorecard {
  readonly id: ScorecardId
  readonly residentId: ResidentId
  /** Whole review periods since the epoch; consecutive cards differ by 1. */
  readonly periodIndex: number
  /** Period label recorded as the review period, such as `2026-11-05..2026-11-18`. */
  readonly label: string
  readonly window: ScorecardWindow
  readonly metrics: readonly MetricResult[]
  /** `below` when at least `scorecardMinMissedMetrics` metrics are `missed`. */
  readonly outcome: ReviewOutcome
  /** Epoch milliseconds when the card was computed. */
  readonly computedAt: number
  /** Whether the review and any improvement step were applied to the workforce record. */
  readonly applied: boolean
  /** Meaningful once `applied` is true. */
  readonly improvement: ImprovementEffect
}

/** Why a resident has no card in a run. */
export type ScorecardSkipReason = 'no-evidence'

/** Outcome of one scoring run. */
export interface ScorecardRun {
  /** The scored period, or `undefined` before the first full period has passed. */
  readonly window?: ScorecardWindow | undefined
  /** Cards applied by this run, in resident order. */
  readonly applied: readonly Scorecard[]
  /** Residents with no card because no metric had a reading. They are scored again at the next run of the period. */
  readonly skipped: readonly { readonly residentId: ResidentId; readonly reason: ScorecardSkipReason }[]
  /** Residents whose card could not be completed; the next run of the period retries them. */
  readonly failed: readonly { readonly residentId: ResidentId; readonly error: Error }[]
}

/** Receives each card after it is applied. */
export type ScorecardListener = (card: Scorecard) => void

/** The `ctx.scorecards` Service Definition. */
export interface ScorecardService {
  /**
   * Register the source of one metric; at most one source serves a metric.
   * @param metric - the metric it measures.
   * @param source - the source.
   * @returns disposer that removes it.
   * @throws ScorecardSourceConflict when the metric already has a source.
   */
  registerSource(metric: ScorecardMetric, source: MetricSource): () => void

  /**
   * Score the latest full period for every active and improving resident that has no applied card for it.
   * The biweekly routine calls this on a timer; calling it again within the period is safe.
   * @returns what was applied, skipped, and failed.
   * @throws WorkforceClosed when the service is closed.
   */
  run(): Promise<ScorecardRun>

  /**
   * Read one card.
   * @param id - card to read.
   * @returns the card, or `undefined`.
   */
  card(id: ScorecardId): Scorecard | undefined

  /**
   * Read a resident's cards, newest period first.
   * @param residentId - the resident.
   * @returns the cards.
   */
  cards(residentId: ResidentId): readonly Scorecard[]

  /**
   * Read one resident's metrics for a window without storing a card or applying a review.
   * Charter and skill trials use this to compare the time each version was in effect.
   * @param residentId - the resident.
   * @param window - the half-open range to measure.
   * @returns one result per metric, in report order.
   * @throws WorkforceClosed when the service is closed.
   * @throws ScorecardSourceFailed when a source throws.
   * @throws ScorecardReadingInvalid when a source returns a reading outside its range.
   */
  measure(residentId: ResidentId, window: ScorecardWindow): Promise<readonly MetricResult[]>

  /**
   * Observe applied cards.
   * @param listener - called after each card is applied; its failure is logged and does not stop the run.
   * @returns disposer that removes the listener.
   */
  onCard(listener: ScorecardListener): () => void
}
