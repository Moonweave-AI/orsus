/**
 * Provider of `ctx.scorecards`: the biweekly routine that scores every active resident on seven metrics, records the
 * result as a review period, and starts improvement after two consecutive below-target cards.
 * @module @moonweaveai/dsh-experimental-workforce/scorecard
 */

import type { Domain } from '@moonweaveai/dsh-storage-domain'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/dsh-util-time'
import type { Clock, TimerHandle } from '@moonweaveai/dsh-util-time'
import { ScorecardReadingInvalid, ScorecardSourceConflict, ScorecardSourceFailed } from './scorecard-errors.ts'
import type { scorecardDomainSpec } from './scorecard-schema.ts'
import {
  RATE_METRICS, SCORECARD_METRICS, ZERO_SAMPLE_METRICS, scorecardId,
} from './scorecard-types.ts'
import type {
  ImprovementEffect, MetricDirection, MetricReading, MetricResult, MetricSource, Scorecard, ScorecardId, ScorecardListener,
  ScorecardMetric, ScorecardRun, ScorecardService, ScorecardWindow,
} from './scorecard-types.ts'
import { WorkforceClosed, WorkforceInvalid } from './errors.ts'
import type { ResidentId, WorkforceRecord, WorkforceService } from './types.ts'

const DAY_MS = 86_400_000

/** Tunables of the scorecard routine; the plugin fills them from validated `Config`. */
export interface ScorecardLimits {
  /** Days in one review period. */
  readonly periodDays: number
  /** Minutes between checks for a period that has no card yet. */
  readonly checkMinutes: number
  /** Missed metrics that make a card `below`, from 1 to 7. */
  readonly minMissedMetrics: number
  /** Review periods an improvement lasts. */
  readonly improvementPeriods: number
  /** Seconds a metric source may take to read one resident. */
  readonly sourceTimeoutSeconds: number
  /** Lowest first-pass acceptance rate. */
  readonly minFirstPassAcceptance: number
  /** Highest cost per accepted task, in US dollars. */
  readonly maxCostPerAcceptedTaskUsd: number
  /** Lowest deadline adherence rate. */
  readonly minDeadlineAdherence: number
  /** Lowest useful-proactive rate. */
  readonly minUsefulProactiveRate: number
  /** Lowest positive share of peer feedback. */
  readonly minPeerFeedback: number
  /** Most safety events in one period. */
  readonly maxSafetyEvents: number
  /** Fewest activations per week. */
  readonly minWeeklyActivations: number
}

/** Options of {@link ScorecardProvider}. */
export interface ScorecardProviderOptions {
  readonly clock: Clock
  readonly limits: ScorecardLimits
  /** The workforce service whose records are scored and whose review and improvement operations the cards apply. */
  readonly workforce: Pick<WorkforceService, 'records' | 'review' | 'startImprovement'>
  readonly logger: { warn(message: string): void }
}

interface MetricSpec {
  readonly direction: MetricDirection
  readonly limit: (limits: ScorecardLimits) => number
  readonly name: string
}

const SPECS: Readonly<Record<ScorecardMetric, MetricSpec>> = {
  firstPassAcceptance: { direction: 'min', limit: l => l.minFirstPassAcceptance, name: 'first-pass acceptance rate' },
  costPerAcceptedTask: { direction: 'max', limit: l => l.maxCostPerAcceptedTaskUsd, name: 'cost per accepted task (USD)' },
  deadlineAdherence: { direction: 'min', limit: l => l.minDeadlineAdherence, name: 'deadline adherence rate' },
  usefulProactive: { direction: 'min', limit: l => l.minUsefulProactiveRate, name: 'useful-proactive rate' },
  peerFeedback: { direction: 'min', limit: l => l.minPeerFeedback, name: 'positive peer feedback share' },
  safetyEvents: { direction: 'max', limit: l => l.maxSafetyEvents, name: 'safety events' },
  utilization: { direction: 'min', limit: l => l.minWeeklyActivations, name: 'activations per week' },
}

function assertLimits(limits: ScorecardLimits): void {
  const whole = (name: string, value: number, min: number): void => {
    if (!Number.isInteger(value) || value < min) throw new WorkforceInvalid(`${name} must be a whole number of at least ${String(min)}`)
  }
  const rate = (name: string, value: number): void => {
    if (!(value >= 0 && value <= 1)) throw new WorkforceInvalid(`${name} must be from 0 to 1`)
  }
  whole('scorecardPeriodDays', limits.periodDays, 1)
  whole('scorecardCheckMinutes', limits.checkMinutes, 1)
  if (limits.checkMinutes * 60_000 > MAX_CLOCK_DELAY_MS) {
    throw new WorkforceInvalid(`scorecardCheckMinutes must be at most ${String(Math.floor(MAX_CLOCK_DELAY_MS / 60_000))}`)
  }
  whole('scorecardMinMissedMetrics', limits.minMissedMetrics, 1)
  if (limits.minMissedMetrics > SCORECARD_METRICS.length) {
    throw new WorkforceInvalid(`scorecardMinMissedMetrics must be at most ${String(SCORECARD_METRICS.length)}`)
  }
  whole('scorecardImprovementPeriods', limits.improvementPeriods, 1)
  whole('scorecardSourceTimeoutSeconds', limits.sourceTimeoutSeconds, 1)
  if (limits.sourceTimeoutSeconds * 1000 > MAX_CLOCK_DELAY_MS) {
    throw new WorkforceInvalid(`scorecardSourceTimeoutSeconds must be at most ${String(Math.floor(MAX_CLOCK_DELAY_MS / 1000))}`)
  }
  whole('scorecardMaxSafetyEvents', limits.maxSafetyEvents, 0)
  rate('scorecardMinFirstPassAcceptance', limits.minFirstPassAcceptance)
  rate('scorecardMinDeadlineAdherence', limits.minDeadlineAdherence)
  rate('scorecardMinUsefulProactiveRate', limits.minUsefulProactiveRate)
  rate('scorecardMinPeerFeedback', limits.minPeerFeedback)
  if (!(limits.maxCostPerAcceptedTaskUsd > 0) || !Number.isFinite(limits.maxCostPerAcceptedTaskUsd)) {
    throw new WorkforceInvalid('scorecardMaxCostPerAcceptedTaskUsd must be a positive number')
  }
  if (!(limits.minWeeklyActivations >= 0) || !Number.isFinite(limits.minWeeklyActivations)) {
    throw new WorkforceInvalid('scorecardMinWeeklyActivations must be a non-negative number')
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function isoDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10)
}

/** Stores scorecards and applies each one to the resident's workforce record exactly once. */
export class ScorecardProvider implements ScorecardService {
  private readonly sources = new Map<ScorecardMetric, MetricSource>()
  private readonly listeners = new Set<ScorecardListener>()
  private readonly timer: TimerHandle
  private tail: Promise<unknown> = Promise.resolve()
  private closed = false
  private routineActive = false
  private readonly closedError = new WorkforceClosed()
  private readonly cancellation = new AbortController()

  /**
   * @param domain - open `scorecard` domain on an atomic backend, owned by the caller.
   * @param options - clock, limits, and the workforce service.
   * @throws WorkforceInvalid when a limit is out of range.
   */
  constructor(
    private readonly domain: Domain<typeof scorecardDomainSpec>,
    private readonly options: ScorecardProviderOptions,
  ) {
    assertLimits(options.limits)
    this.timer = options.clock.setInterval(() => this.routine(), options.limits.checkMinutes * 60_000)
  }

  /**
   * Stop the routine timer, refuse further runs, abandon queued runs, and wait for the running one.
   * A source read in flight is abandoned, so a source that never answers cannot block unloading.
   */
  async close(): Promise<void> {
    this.closed = true
    this.options.clock.clearInterval(this.timer)
    this.cancellation.abort()
    await this.tail
  }

  /** @inheritDoc */
  registerSource(metric: ScorecardMetric, source: MetricSource): () => void {
    if (this.sources.has(metric)) throw new ScorecardSourceConflict(metric)
    this.sources.set(metric, source)
    return () => {
      if (this.sources.get(metric) === source) this.sources.delete(metric)
    }
  }

  /** @inheritDoc */
  run(): Promise<ScorecardRun> {
    return this.serial(() => this.scorePeriod())
  }

  /** @inheritDoc */
  card(id: ScorecardId): Scorecard | undefined {
    const found = this.domain.table('cards').get(id)
    return found === undefined ? undefined : structuredClone(found)
  }

  /** @inheritDoc */
  cards(residentId: ResidentId): readonly Scorecard[] {
    return [...this.domain.table('cards').entries()].map(([, row]) => row)
      .filter(row => row.residentId === residentId)
      .sort((a, b) => b.periodIndex - a.periodIndex)
      .map(row => structuredClone(row))
  }

  /** @inheritDoc */
  onCard(listener: ScorecardListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** One timer tick: skip it while an earlier routine run is still unfinished, so runs never pile up. */
  private async routine(): Promise<void> {
    if (this.routineActive) return
    this.routineActive = true
    try {
      await this.run()
    } catch (error) {
      this.options.logger.warn(`scorecard: routine run failed: ${String(error)}`)
    } finally {
      this.routineActive = false
    }
  }

  private now(): number {
    return this.options.clock.now().getTime()
  }

  private async scorePeriod(): Promise<ScorecardRun> {
    const periodMs = this.options.limits.periodDays * DAY_MS
    const periodIndex = Math.floor(this.now() / periodMs) - 1
    if (periodIndex < 0) return { applied: [], skipped: [], failed: [] }
    const window: ScorecardWindow = { from: periodIndex * periodMs, to: (periodIndex + 1) * periodMs }
    const applied: Scorecard[] = []
    const skipped: { residentId: ResidentId; reason: 'no-evidence' }[] = []
    const failed: { residentId: ResidentId; error: Error }[] = []
    const fail = (residentId: ResidentId, error: unknown): void => {
      const wrapped = toError(error)
      failed.push({ residentId, error: wrapped })
      this.options.logger.warn(`scorecard: resident '${residentId}' not scored: ${wrapped.message}`)
    }
    const isScored = (record: WorkforceRecord): boolean => record.state === 'active' || record.state === 'improvement'
    // Cards of earlier periods whose review or improvement step did not finish are completed before the latest period.
    const unapplied = [...this.domain.table('cards').entries()].map(([, row]) => row).filter(card => !card.applied)
      .sort((a, b) => a.periodIndex - b.periodIndex)
    const blocked = new Set<ResidentId>()
    for (const card of unapplied) {
      const record = this.options.workforce.records().find(entry => entry.residentId === card.residentId)
      if (!record || !isScored(record) || blocked.has(card.residentId)) continue
      try {
        applied.push(await this.apply(card, record))
      } catch (error) {
        blocked.add(card.residentId)
        fail(card.residentId, error)
      }
    }
    const scored = this.options.workforce.records()
      .filter(record => isScored(record) && record.hiredAt < window.to && !blocked.has(record.residentId))
    for (const record of scored) {
      try {
        const card = await this.scoreOne(record, periodIndex, window)
        if (card === 'skipped') skipped.push({ residentId: record.residentId, reason: 'no-evidence' })
        else if (card !== undefined) applied.push(card)
      } catch (error) {
        if (this.closed) break
        fail(record.residentId, error)
      }
    }
    for (const card of applied) this.notify(card)
    return { window, applied, skipped, failed }
  }

  private async scoreOne(
    record: WorkforceRecord,
    periodIndex: number,
    window: ScorecardWindow,
  ): Promise<Scorecard | 'skipped' | undefined> {
    // An existing card of this period is already applied or was just finished by the unapplied-card pass.
    if (this.domain.table('cards').get(scorecardId(record.residentId, periodIndex)) !== undefined) return undefined
    const metrics = await this.readMetrics(record.residentId, window)
    if (!metrics.some(metric => metric.status === 'met' || metric.status === 'missed')) return 'skipped'
    const missed = metrics.filter(metric => metric.status === 'missed').length
    const card: Scorecard = {
      id: scorecardId(record.residentId, periodIndex), residentId: record.residentId, periodIndex,
      label: `${isoDate(window.from)}..${isoDate(window.to - 1)}`, window, metrics,
      outcome: missed >= this.options.limits.minMissedMetrics ? 'below' : 'meets',
      computedAt: this.now(), applied: false, improvement: 'none',
    }
    await this.domain.transaction((tx) => { tx.table('cards').put(card.id, card) })
    return this.apply(card, record)
  }

  /** @inheritDoc */
  async measure(residentId: ResidentId, window: ScorecardWindow): Promise<readonly MetricResult[]> {
    if (this.closed) throw new WorkforceClosed()
    return this.readMetrics(residentId, window)
  }

  private async readMetrics(residentId: ResidentId, window: ScorecardWindow): Promise<MetricResult[]> {
    const results: MetricResult[] = []
    for (const metric of SCORECARD_METRICS) {
      const limit = SPECS[metric].limit(this.options.limits)
      const source = this.sources.get(metric)
      if (source === undefined) {
        results.push({ metric, status: 'no-source', sample: 0, limit })
        continue
      }
      const reading = await this.readSource(metric, source, residentId, window)
      // A count of nothing is a real 0; only a ratio over nothing has no value.
      const zeroCount = reading.sample === 0 && ZERO_SAMPLE_METRICS.includes(metric)
      if (reading.sample === 0 && !zeroCount) {
        results.push({ metric, status: 'no-data', sample: 0, limit })
        continue
      }
      const value = zeroCount ? 0 : reading.value
      const met = SPECS[metric].direction === 'min' ? value >= limit : value <= limit
      results.push({ metric, status: met ? 'met' : 'missed', value, sample: reading.sample, limit })
    }
    return results
  }

  private async readSource(
    metric: ScorecardMetric,
    source: MetricSource,
    residentId: ResidentId,
    window: ScorecardWindow,
  ): Promise<MetricReading> {
    let reading: MetricReading
    try {
      reading = await this.readWithin(source, residentId, window)
    } catch (error) {
      if (error === this.closedError) throw error
      throw new ScorecardSourceFailed(metric, residentId, error)
    }
    const { value, sample } = reading
    if (!Number.isFinite(value) || value < 0) {
      throw new ScorecardReadingInvalid(metric, residentId, 'the value must be a non-negative number')
    }
    if (RATE_METRICS.includes(metric) && value > 1) throw new ScorecardReadingInvalid(metric, residentId, 'a rate must be from 0 to 1')
    if (!Number.isInteger(sample) || sample < 0) {
      throw new ScorecardReadingInvalid(metric, residentId, 'the sample must be a non-negative whole number')
    }
    return { value, sample }
  }

  /** Read a source, giving up when it takes longer than `sourceTimeoutSeconds` or the provider closes. */
  private async readWithin(source: MetricSource, residentId: ResidentId, window: ScorecardWindow): Promise<MetricReading> {
    const seconds = this.options.limits.sourceTimeoutSeconds
    let expire!: (error: Error) => void
    const timeout = new Promise<never>((_resolve, reject) => { expire = reject })
    const timer = this.options.clock.setTimeout(() => { expire(new Error(`no reading within ${String(seconds)} seconds`)) }, seconds * 1000)
    const { signal } = this.cancellation
    let cancel!: () => void
    const aborted = new Promise<never>((_resolve, reject) => { cancel = () => { reject(this.closedError) } })
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const read = source.read(residentId, window)
      return await Promise.race([read, timeout, aborted])
    } finally {
      signal.removeEventListener('abort', cancel)
      this.options.clock.clearTimeout(timer)
    }
  }

  /** Record the review, then start improvement after a second consecutive below card; each step repeats safely. */
  private async apply(card: Scorecard, record: WorkforceRecord): Promise<Scorecard> {
    const { workforce } = this.options
    const reviewed = record.history.some(entry => entry.kind === 'review' && entry.period === card.label)
    let current = reviewed
      ? record
      : await workforce.review(card.residentId, { label: card.label, outcome: card.outcome, note: this.note(card) })
    if (current.state === 'active' && card.outcome === 'below' && this.previousBelow(card)) {
      current = await workforce.startImprovement(card.residentId, this.targets(card))
    }
    const done: Scorecard = { ...card, applied: true, improvement: this.effect(card, current) }
    await this.domain.transaction((tx) => { tx.table('cards').put(done.id, done) })
    return structuredClone(done)
  }

  private previousBelow(card: Scorecard): boolean {
    return this.cards(card.residentId).some(other => other.applied && other.outcome === 'below' && other.window.to === card.window.from)
  }

  private note(card: Scorecard): string {
    const missed = card.metrics.filter(metric => metric.status === 'missed').map(metric => SPECS[metric.metric].name)
    return missed.length === 0 ? 'all measured metrics met' : `missed: ${missed.join(', ')}`
  }

  private targets(card: Scorecard): string[] {
    const missed = card.metrics.filter(metric => metric.status === 'missed')
    return missed.map((metric) => {
      const bound = SPECS[metric.metric].direction === 'min' ? 'at least' : 'at most'
      return `${SPECS[metric.metric].name}: ${bound} ${String(metric.limit)} (was ${String(metric.value)})`
    })
  }

  private effect(card: Scorecard, current: WorkforceRecord): ImprovementEffect {
    let lastTo: string | undefined
    let before: string | undefined
    let reviewsSinceImprovement = 0
    for (const entry of current.history) {
      if (entry.kind === 'transition') {
        lastTo = entry.to
        if (entry.to === 'improvement') reviewsSinceImprovement = 0
      } else if (entry.kind === 'review') {
        reviewsSinceImprovement++
        if (entry.period === card.label) before = lastTo
      }
    }
    if (before === 'improvement' && current.state === 'active') return 'recovered'
    if (before === 'active' && current.state === 'improvement') return 'started'
    if (current.state !== 'improvement') return 'none'
    return reviewsSinceImprovement >= this.options.limits.improvementPeriods ? 'exhausted' : 'ongoing'
  }

  private notify(card: Scorecard): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(structuredClone(card))
      } catch (error) {
        this.options.logger.warn(`scorecard: listener failed for '${card.id}': ${String(error)}`)
      }
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new WorkforceClosed())
    const run = this.tail.then(() => this.closed ? Promise.reject(new WorkforceClosed()) : work())
    this.tail = run.catch(() => undefined)
    return run
  }
}
