import { afterEach, describe, expect, it, vi } from 'vitest'
import { getEventListeners } from 'node:events'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  SCORECARD_METRICS, ScorecardProvider, scorecardDomainSpec, scorecardId,
  OffboardingNotDue, WorkforceInvalid, type MetricReading, type Scorecard, type ScorecardMetric, type WorkforceService,
} from '../src/index.ts'
import { owner } from './harness.ts'
import {
  BAD, GOOD, LIMITS, PERIOD_MS, activeResident, endOfPeriod, registerSources, scorecardSetup, workforceOf, type ScorecardHarness,
} from './scorecard-harness.ts'

const contexts: Context[] = []
const boot = async (...args: Parameters<typeof scorecardSetup>): Promise<ScorecardHarness> => {
  const h = await scorecardSetup(...args)
  contexts.push(h.ctx)
  return h
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

const periodOf = (h: ScorecardHarness): number => Math.floor(h.clock.now().getTime() / PERIOD_MS) - 1

describe('scoring one period', () => {
  it('stores a meeting card, records the review, and notifies listeners', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    await endOfPeriod(h)
    const seen: Scorecard[] = []
    h.scorecards.onCard(card => seen.push(card))
    const run = await h.scorecards.run()
    expect(run.window).toEqual({ from: periodOf(h) * PERIOD_MS, to: (periodOf(h) + 1) * PERIOD_MS })
    expect(run.skipped).toEqual([])
    expect(run.failed).toEqual([])
    const [card] = run.applied
    expect(card).toMatchObject({
      residentId, outcome: 'meets', applied: true, improvement: 'none', periodIndex: periodOf(h),
      id: scorecardId(residentId, periodOf(h)),
    })
    expect(card?.label).toMatch(/^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/)
    expect(card?.metrics.map(metric => metric.metric)).toEqual([...SCORECARD_METRICS])
    expect(card?.metrics.every(metric => metric.status === 'met')).toBe(true)
    expect(seen).toEqual([card])
    expect(h.scorecards.card(card!.id)).toEqual(card)
    expect(h.scorecards.cards(residentId)).toEqual([card])
    const review = h.workforce.record(residentId)?.history.find(entry => entry.kind === 'review')
    expect(review).toMatchObject({ kind: 'review', period: card?.label, outcome: 'meets', note: 'all measured metrics met' })
  })

  it('scores a repeated run once and a restarted provider from the stored card', async () => {
    const h = await boot()
    await activeResident(h)
    await endOfPeriod(h)
    expect((await h.scorecards.run()).applied).toHaveLength(1)
    expect((await h.scorecards.run()).applied).toEqual([])
    const restarted = new ScorecardProvider(h.scorecardDomain, h.options)
    try {
      expect((await restarted.run()).applied).toEqual([])
    } finally {
      await restarted.close()
    }
    expect(h.workforce.records()[0]?.history.filter(entry => entry.kind === 'review')).toHaveLength(1)
  })

  it('returns copies of stored cards', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    await endOfPeriod(h)
    const [card] = (await h.scorecards.run()).applied
    ;(card as { label: string }).label = 'changed'
    ;(h.scorecards.cards(residentId)[0] as { label: string }).label = 'changed'
    expect(h.scorecards.card(scorecardId(residentId, periodOf(h)))?.label).not.toBe('changed')
    expect(h.scorecards.card(scorecardId(residentId, 1))).toBeUndefined()
  })

  it('does nothing before the first full period has passed', async () => {
    const clock = createFakeClock(new Date(86_400_000))
    const provider = await boot()
    const early = new ScorecardProvider(provider.scorecardDomain, {
      ...provider.options, clock, workforce: workforceOf(provider, { records: () => { throw new Error('unread') } }),
    })
    try {
      expect(await early.run()).toEqual({ applied: [], skipped: [], failed: [] })
    } finally {
      await early.close()
    }
  })

  it('scores only active and improving residents hired before the window ended', async () => {
    const h = await boot()
    const dormant = await activeResident(h)
    await h.workforce.markDormant(dormant.residentId, 'idle')
    const scored = await activeResident(h)
    await endOfPeriod(h)
    const late = await activeResident(h)
    const run = await h.scorecards.run()
    expect(run.applied.map(card => card.residentId)).toEqual([scored.residentId])
    expect(h.scorecards.cards(late.residentId)).toEqual([])
    expect(h.scorecards.cards(dormant.residentId)).toEqual([])
  })
})

describe('metric judgement', () => {
  const run = async (readings: Partial<Record<ScorecardMetric, MetricReading>>, overrides = {}) => {
    const h = await boot(overrides)
    h.readings.default = readings
    await activeResident(h)
    await endOfPeriod(h)
    return { h, run: await h.scorecards.run() }
  }

  it('judges a rate and utilization against lower bounds, inclusive', async () => {
    const { run: result } = await run({ ...GOOD, firstPassAcceptance: { value: 0.6, sample: 1 }, utilization: { value: 1, sample: 1 } })
    expect(result.applied[0]?.metrics.filter(metric => metric.status === 'missed')).toEqual([])
  })

  it('judges cost and safety events against upper bounds, inclusive', async () => {
    const { run: result } = await run({
      ...GOOD, costPerAcceptedTask: { value: 5, sample: 1 }, safetyEvents: { value: 0, sample: 1 },
    })
    expect(result.applied[0]?.outcome).toBe('meets')
    const { run: worse } = await run({
      ...GOOD, costPerAcceptedTask: { value: 5.01, sample: 1 }, safetyEvents: { value: 1, sample: 1 },
    })
    expect(worse.applied[0]).toMatchObject({ outcome: 'below' })
    expect(worse.applied[0]?.metrics.filter(metric => metric.status === 'missed').map(metric => metric.metric))
      .toEqual(['costPerAcceptedTask', 'safetyEvents'])
  })

  it('needs the configured number of missed metrics to fall below', async () => {
    const one = await run({ ...GOOD, firstPassAcceptance: { value: 0, sample: 3 } })
    expect(one.run.applied[0]?.outcome).toBe('meets')
    expect(one.h.workforce.records()[0]?.history.find(entry => entry.kind === 'review')?.note).toBe('missed: first-pass acceptance rate')
    const lenient = await run({ ...BAD }, { minMissedMetrics: 4 })
    expect(lenient.run.applied[0]?.outcome).toBe('meets')
    const strict = await run({ ...BAD }, { minMissedMetrics: 3 })
    expect(strict.run.applied[0]?.outcome).toBe('below')
  })

  it('treats a zero sample as no data and an unregistered metric as no source', async () => {
    const { run: result } = await run({ firstPassAcceptance: { value: 0, sample: 0 }, utilization: GOOD.utilization })
    const card = result.applied[0]
    expect(card?.metrics.find(metric => metric.metric === 'firstPassAcceptance'))
      .toEqual({ metric: 'firstPassAcceptance', status: 'no-data', sample: 0, limit: 0.6 })
    expect(card?.metrics.find(metric => metric.metric === 'utilization')).toMatchObject({ status: 'met', value: 5, sample: 2 })
  })

  it('reads a zero sample of safety events and utilization as the value 0', async () => {
    const { run: result } = await run({ ...GOOD, safetyEvents: { value: 0, sample: 0 }, utilization: { value: 0, sample: 0 } })
    const metrics = result.applied[0]?.metrics
    expect(metrics?.find(metric => metric.metric === 'safetyEvents')).toMatchObject({ status: 'met', value: 0, sample: 0 })
    expect(metrics?.find(metric => metric.metric === 'utilization')).toMatchObject({ status: 'missed', value: 0, sample: 0 })
    const idle = await run({ utilization: { value: 0, sample: 0 } })
    expect(idle.run.skipped).toEqual([])
    expect(idle.run.applied[0]?.metrics.find(metric => metric.metric === 'utilization')).toMatchObject({ status: 'missed' })
  })
})

describe('no evidence and source failures', () => {
  it('gives no card to a resident whose metrics have no reading', async () => {
    const h = await boot({}, {}, false)
    const { residentId } = await activeResident(h)
    await endOfPeriod(h)
    const result = await h.scorecards.run()
    expect(result.skipped).toEqual([{ residentId, reason: 'no-evidence' }])
    expect(result.applied).toEqual([])
    expect(h.scorecards.cards(residentId)).toEqual([])
    expect(h.workforce.record(residentId)?.history.some(entry => entry.kind === 'review')).toBe(false)
    h.scorecards.registerSource('firstPassAcceptance', { read: () => Promise.resolve({ value: 0, sample: 0 }) })
    expect((await h.scorecards.run()).skipped).toHaveLength(1)
  })

  it('stores no card when a source throws, keeps scoring others, and retries', async () => {
    const h = await boot()
    const broken = await activeResident(h)
    const fine = await activeResident(h)
    h.readings.failing.set(broken.residentId, 'peerFeedback')
    await endOfPeriod(h)
    const first = await h.scorecards.run()
    expect(first.applied.map(card => card.residentId)).toEqual([fine.residentId])
    expect(first.failed).toHaveLength(1)
    expect(first.failed[0]).toMatchObject({
      residentId: broken.residentId, error: { code: 'scorecard-source-failed', metric: 'peerFeedback' },
    })
    expect(first.failed[0]?.error.cause).toEqual(new Error('no reading for peerFeedback'))
    expect(h.warnings.some(message => message.includes(broken.residentId))).toBe(true)
    expect(h.scorecards.cards(broken.residentId)).toEqual([])
    h.readings.failing.delete(broken.residentId)
    const second = await h.scorecards.run()
    expect(second.applied.map(card => card.residentId)).toEqual([broken.residentId])
  })

  it.each<[string, MetricReading, string]>([
    ['NaN', { value: Number.NaN, sample: 1 }, 'non-negative number'],
    ['infinity', { value: Number.POSITIVE_INFINITY, sample: 1 }, 'non-negative number'],
    ['negative', { value: -1, sample: 1 }, 'non-negative number'],
    ['a rate above 1', { value: 1.2, sample: 1 }, 'from 0 to 1'],
    ['a fractional sample', { value: 0.5, sample: 1.5 }, 'whole number'],
    ['a negative sample', { value: 0.5, sample: -1 }, 'whole number'],
  ])('rejects a reading with %s', async (_name, reading, reason) => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    h.readings.default = { ...GOOD, firstPassAcceptance: reading }
    await endOfPeriod(h)
    const result = await h.scorecards.run()
    expect(result.applied).toEqual([])
    expect(result.failed[0]).toMatchObject({ residentId, error: { code: 'scorecard-reading-invalid', metric: 'firstPassAcceptance' } })
    expect(result.failed[0]?.error.message).toContain(reason)
    expect(h.scorecards.cards(residentId)).toEqual([])
  })

  it('accepts a count above 1 for cost, safety, and utilization', async () => {
    const h = await boot()
    h.readings.default = { ...GOOD, costPerAcceptedTask: { value: 3, sample: 1 }, safetyEvents: { value: 0, sample: 1 } }
    await activeResident(h)
    await endOfPeriod(h)
    expect((await h.scorecards.run()).failed).toEqual([])
  })
})

describe('improvement', () => {
  const scoreBelow = async (h: ScorecardHarness): Promise<Scorecard> => {
    await endOfPeriod(h)
    const [card] = (await h.scorecards.run()).applied
    return card!
  }

  it('starts improvement after two consecutive below cards and ends it on a meeting card', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    h.readings.default = { ...BAD }
    const first = await scoreBelow(h)
    expect(first).toMatchObject({ outcome: 'below', improvement: 'none' })
    expect(h.workforce.record(residentId)?.state).toBe('active')
    const second = await scoreBelow(h)
    expect(second).toMatchObject({ outcome: 'below', improvement: 'started' })
    const record = h.workforce.record(residentId)
    expect(record?.state).toBe('improvement')
    expect(record?.improvement?.targets).toEqual([
      'first-pass acceptance rate: at least 0.6 (was 0.2)',
      'cost per accepted task (USD): at most 5 (was 9)',
      'deadline adherence rate: at least 0.7 (was 0.1)',
    ])
    h.readings.default = { ...GOOD }
    expect(await scoreBelow(h)).toMatchObject({ outcome: 'meets', improvement: 'recovered' })
    expect(h.workforce.record(residentId)?.state).toBe('active')
    expect(h.scorecards.cards(residentId).map(card => card.improvement)).toEqual(['recovered', 'started', 'none'])
  })

  it('marks improvement exhausted after the configured periods and leaves offboarding to a human', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    h.readings.default = { ...BAD }
    await scoreBelow(h)
    await scoreBelow(h)
    const reason = { kind: 'failed-improvement', detail: 'Targets missed.' } as const
    expect(await scoreBelow(h)).toMatchObject({ outcome: 'below', improvement: 'ongoing' })
    await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).rejects.toBeInstanceOf(OffboardingNotDue)
    expect(await scoreBelow(h)).toMatchObject({ outcome: 'below', improvement: 'exhausted' })
    await expect(h.workforce.proposeOffboarding(residentId, reason, owner)).resolves.toMatchObject({ state: 'pending' })
    expect(await scoreBelow(h)).toMatchObject({ improvement: 'exhausted' })
    expect(h.workforce.record(residentId)?.state).toBe('improvement')
  })

  it('does not start improvement from non-consecutive or unapplied below cards', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    h.readings.default = { ...BAD }
    await scoreBelow(h)
    h.readings.default = { ...GOOD }
    await scoreBelow(h)
    h.readings.default = { ...BAD }
    expect((await scoreBelow(h)).improvement).toBe('none')
    await endOfPeriod(h)
    await endOfPeriod(h)
    expect((await h.scorecards.run()).applied[0]?.improvement).toBe('none')
    const gapPrevious = h.scorecards.cards(residentId)[1]
    expect(gapPrevious?.outcome).toBe('below')
    expect(h.workforce.record(residentId)?.state).toBe('active')
    const unapplied = h.scorecards.cards(residentId)[0]!
    await h.scorecardDomain.transaction((tx) => {
      tx.table('cards').put(unapplied.id, { ...unapplied, applied: false })
    })
    await endOfPeriod(h)
    expect((await h.scorecards.run()).applied[0]?.improvement).toBe('none')
  })
})

describe('resuming after a failure', () => {
  it('applies a stored card without repeating its review', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    h.readings.default = { ...BAD }
    await endOfPeriod(h)
    await h.scorecards.run()
    let fail = true
    const flaky: Pick<WorkforceService, 'records' | 'review' | 'startImprovement'> = {
      records: () => h.workforce.records(),
      review: (id, period) => h.workforce.review(id, period),
      startImprovement: (id, targets) => {
        if (!fail) return h.workforce.startImprovement(id, targets)
        fail = false
        return Promise.reject(new Error('inbox down'))
      },
    }
    const provider = new ScorecardProvider(h.scorecardDomain, { ...h.options, workforce: flaky })
    registerSources(provider, h.readings)
    try {
      await endOfPeriod(h)
      const first = await provider.run()
      expect(first.failed[0]).toMatchObject({ residentId, error: { message: 'inbox down' } })
      const stored = provider.cards(residentId)[0]
      expect(stored).toMatchObject({ applied: false, outcome: 'below' })
      expect(h.workforce.record(residentId)?.history.filter(entry => entry.kind === 'review')).toHaveLength(2)
      const second = await provider.run()
      expect(second.applied[0]).toMatchObject({ improvement: 'started', applied: true })
      expect(h.workforce.record(residentId)?.history.filter(entry => entry.kind === 'review')).toHaveLength(2)
      expect(h.workforce.record(residentId)?.state).toBe('improvement')
    } finally {
      await provider.close()
    }
  })

  it('resumes when the improvement started but the card was not marked applied', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    h.readings.default = { ...BAD }
    await endOfPeriod(h)
    await h.scorecards.run()
    await endOfPeriod(h)
    await h.scorecards.run()
    const done = h.scorecards.cards(residentId)[0]!
    expect(done.improvement).toBe('started')
    await h.scorecardDomain.transaction((tx) => { tx.table('cards').put(done.id, { ...done, applied: false, improvement: 'none' }) })
    const [again] = (await h.scorecards.run()).applied
    expect(again).toMatchObject({ applied: true, improvement: 'started' })
  })

  describe('across a period boundary', () => {
    const flakyProvider = (h: ScorecardHarness, fail: () => boolean): ScorecardProvider => {
      const provider = new ScorecardProvider(h.scorecardDomain, {
        ...h.options,
        workforce: workforceOf(h, {
          startImprovement: (id, targets) => fail() ? Promise.reject(new Error('inbox down')) : h.workforce.startImprovement(id, targets),
        }),
      })
      registerSources(provider, h.readings)
      return provider
    }

    it('finishes an unapplied card of an earlier period before scoring the latest one', async () => {
      const h = await boot()
      const { residentId } = await activeResident(h)
      h.readings.default = { ...BAD }
      await endOfPeriod(h)
      await h.scorecards.run()
      await endOfPeriod(h)
      const provider = flakyProvider(h, () => true)
      try {
        expect((await provider.run()).failed).toHaveLength(1)
      } finally {
        await provider.close()
      }
      expect(h.workforce.record(residentId)?.state).toBe('active')
      await endOfPeriod(h)
      const result = await h.scorecards.run()
      expect(result.applied.map(card => [card.periodIndex, card.improvement])).toEqual([
        [periodOf(h) - 1, 'started'], [periodOf(h), 'ongoing'],
      ])
      expect(h.workforce.record(residentId)?.state).toBe('improvement')
    })

    it('finishes the unapplied cards of several residents in period order', async () => {
      const h = await boot()
      const first = await activeResident(h)
      const second = await activeResident(h)
      h.readings.default = { ...BAD }
      await endOfPeriod(h)
      await h.scorecards.run()
      await endOfPeriod(h)
      const provider = flakyProvider(h, () => true)
      try {
        expect((await provider.run()).failed).toHaveLength(2)
      } finally {
        await provider.close()
      }
      await endOfPeriod(h)
      const result = await h.scorecards.run()
      expect(result.applied.filter(card => card.improvement === 'started').map(card => card.residentId))
        .toEqual([first.residentId, second.residentId])
    })

    it('reports a persistent failure once and holds back that resident\'s later period', async () => {
      const h = await boot()
      const { residentId } = await activeResident(h)
      h.readings.default = { ...BAD }
      await endOfPeriod(h)
      await h.scorecards.run()
      await endOfPeriod(h)
      const provider = flakyProvider(h, () => true)
      try {
        await provider.run()
        await endOfPeriod(h)
        const result = await provider.run()
        expect(result.failed).toHaveLength(1)
        expect(result.applied).toEqual([])
        expect(h.scorecards.cards(residentId).map(card => card.periodIndex)).toEqual([periodOf(h) - 1, periodOf(h) - 2])
      } finally {
        await provider.close()
      }
    })

    it('leaves an unapplied card of a resident that is no longer scored', async () => {
      const h = await boot()
      const { residentId } = await activeResident(h)
      h.readings.default = { ...BAD }
      await endOfPeriod(h)
      await h.scorecards.run()
      await endOfPeriod(h)
      const provider = flakyProvider(h, () => true)
      try {
        await provider.run()
      } finally {
        await provider.close()
      }
      await h.workforce.markDormant(residentId, 'idle')
      await endOfPeriod(h)
      const result = await h.scorecards.run()
      expect(result).toMatchObject({ applied: [], failed: [] })
      expect(h.scorecards.cards(residentId)[0]).toMatchObject({ applied: false })
    })
  })

  it('reports a failure that is not an Error with a message', async () => {
    const h = await boot()
    const { residentId } = await activeResident(h)
    await endOfPeriod(h)
    const provider = new ScorecardProvider(h.scorecardDomain, {
      ...h.options,
      workforce: workforceOf(h, { review: async () => { throw 'plain text' } }),
    })
    registerSources(provider, h.readings)
    try {
      const result = await provider.run()
      expect(result.failed).toHaveLength(1)
      expect(result.failed[0]).toMatchObject({ residentId, error: { message: 'plain text' } })
    } finally {
      await provider.close()
    }
  })
})

describe('sources, listeners, and lifecycle', () => {
  it('allows one source per metric and frees it on disposal', async () => {
    const h = await boot({}, {}, false)
    const first = { read: () => Promise.resolve(GOOD.utilization) }
    const other = { read: () => Promise.resolve(GOOD.utilization) }
    const dispose = h.scorecards.registerSource('utilization', first)
    expect(() => h.scorecards.registerSource('utilization', other)).toThrow(expect.objectContaining({ code: 'scorecard-source-conflict' }))
    dispose()
    const second = h.scorecards.registerSource('utilization', other)
    dispose()
    expect(() => h.scorecards.registerSource('utilization', first)).toThrow()
    second()
    h.scorecards.registerSource('utilization', first)
  })

  it('isolates a failing listener and honours unsubscribe', async () => {
    const h = await boot()
    await activeResident(h)
    await endOfPeriod(h)
    const calls: string[] = []
    h.scorecards.onCard(() => { throw new Error('listener boom') })
    const off = h.scorecards.onCard(() => calls.push('removed'))
    h.scorecards.onCard(() => calls.push('kept'))
    off()
    const result = await h.scorecards.run()
    expect(result.applied).toHaveLength(1)
    expect(calls).toEqual(['kept'])
    expect(h.warnings.some(message => message.includes('listener failed') && message.includes('listener boom'))).toBe(true)
  })

  it('runs on its timer and logs a run that fails', async () => {
    const h = await boot({}, {}, true, true)
    await activeResident(h)
    await endOfPeriod(h)
    expect(h.scorecards.cards(h.workforce.records()[0]!.residentId).length).toBe(1)
    const failing = new ScorecardProvider(h.scorecardDomain, {
      ...h.options,
      limits: { ...LIMITS, checkMinutes: 60 },
      workforce: workforceOf(h, { records: () => { throw new Error('records unreadable') } }),
    })
    try {
      await h.clock.advance(60 * 60_000)
      expect(h.warnings.some(message => message.includes('routine run failed') && message.includes('records unreadable'))).toBe(true)
    } finally {
      await failing.close()
    }
  })

  it('stops the timer and refuses runs once closed', async () => {
    const h = await boot({}, {}, true, true)
    await activeResident(h)
    await h.scorecards.close()
    await expect(h.scorecards.run()).rejects.toMatchObject({ code: 'closed' })
    await endOfPeriod(h)
    expect(h.scorecards.cards(h.workforce.records()[0]!.residentId)).toEqual([])
    expect(h.warnings).toEqual([])
  })

  describe('sources that do not answer', () => {
    const hang = (): Promise<never> => new Promise<never>(() => undefined)
    const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve))
    const serve = (h: ScorecardHarness, read: (id: ResidentId, metric: ScorecardMetric) => Promise<MetricReading>): void => {
      for (const metric of SCORECARD_METRICS) h.scorecards.registerSource(metric, { read: id => read(id, metric) })
    }

    it.each(['success', 'rejection', 'synchronous throw', 'timeout', 'close'] as const)(
      'releases the read timer and cancellation listener after %s', async (outcome) => {
        const h = await boot({ sourceTimeoutSeconds: 1 }, {}, false)
        const { residentId } = await activeResident(h)
        await endOfPeriod(h)
        const added = vi.spyOn(AbortSignal.prototype, 'addEventListener')
        const timers = vi.spyOn(h.options.clock, 'setTimeout')
        const cleared = vi.spyOn(h.options.clock, 'clearTimeout')
        const failure = new Error('source unavailable')
        h.scorecards.registerSource('peerFeedback', {
          read: () => {
            if (outcome === 'synchronous throw') throw failure
            if (outcome === 'rejection') return Promise.reject(failure)
            if (outcome === 'success') return Promise.resolve(GOOD.peerFeedback)
            return hang()
          },
        })
        const running = h.scorecards.run()
        await flush()
        const signal = added.mock.contexts[0]
        if (!(signal instanceof AbortSignal)) throw new Error('no source cancellation signal registered')
        if (outcome === 'timeout' || outcome === 'close') {
          expect(getEventListeners(signal, 'abort')).toHaveLength(1)
          if (outcome === 'timeout') await h.clock.advance(1000)
          else await h.scorecards.close()
        }
        const result = await running
        if (outcome === 'success') expect(result.applied).toHaveLength(1)
        else if (outcome === 'close') expect(result).toMatchObject({ applied: [], failed: [] })
        else {
          expect(result.failed).toMatchObject([{ residentId, error: { code: 'scorecard-source-failed' } }])
          expect(h.scorecards.cards(residentId)).toEqual([])
          if (outcome !== 'timeout') expect(result.failed[0]?.error.cause).toBe(failure)
        }
        expect(cleared).toHaveBeenCalledTimes(timers.mock.calls.length)
        for (const result of timers.mock.results) expect(cleared).toHaveBeenCalledWith(result.value)
        expect(getEventListeners(signal, 'abort')).toEqual([])
        await h.clock.advance(1000)
        await flush()
      },
    )

    it('retains no cancellation listeners across successful periods', async () => {
      const h = await boot()
      await activeResident(h)
      const added = vi.spyOn(AbortSignal.prototype, 'addEventListener')
      for (let period = 0; period < 3; period++) {
        await endOfPeriod(h)
        expect((await h.scorecards.run()).applied).toHaveLength(1)
        const signal = added.mock.contexts[0]
        if (!(signal instanceof AbortSignal)) throw new Error('no source cancellation signal registered')
        expect(getEventListeners(signal, 'abort')).toEqual([])
      }
      expect(added).toHaveBeenCalledTimes(3 * SCORECARD_METRICS.length)
    })

    it('fails only the resident whose source times out', async () => {
      const h = await boot({ sourceTimeoutSeconds: 5 }, {}, false)
      const stuck = await activeResident(h)
      const fine = await activeResident(h)
      serve(h, (id, metric) => id === stuck.residentId ? hang() : Promise.resolve(GOOD[metric]))
      await endOfPeriod(h)
      const running = h.scorecards.run()
      await flush()
      await h.clock.advance(5000)
      const result = await running
      expect(result.applied.map(card => card.residentId)).toEqual([fine.residentId])
      expect(result.failed).toHaveLength(1)
      expect(result.failed[0]).toMatchObject({ residentId: stuck.residentId, error: { code: 'scorecard-source-failed' } })
      expect(result.failed[0]?.error.cause).toEqual(new Error('no reading within 5 seconds'))
    })

    it('ignores a late rejection of a source that already timed out', async () => {
      const h = await boot({ sourceTimeoutSeconds: 1 }, {}, false)
      await activeResident(h)
      let reject: (error: Error) => void = () => undefined
      serve(h, () => new Promise<MetricReading>((_resolve, fail) => { reject = fail }))
      await endOfPeriod(h)
      const running = h.scorecards.run()
      await flush()
      await h.clock.advance(1000)
      expect((await running).failed).toHaveLength(1)
      reject(new Error('too late'))
      await flush()
    })

    it('abandons the running read and queued runs on close, so unloading does not hang', async () => {
      const h = await boot({ sourceTimeoutSeconds: 86_400 }, {}, false)
      await activeResident(h)
      serve(h, hang)
      await endOfPeriod(h)
      const running = h.scorecards.run()
      const queued = h.scorecards.run()
      const queuedRejected = expect(queued).rejects.toMatchObject({ code: 'closed' })
      await flush()
      await h.scorecards.close()
      expect(await running).toMatchObject({ applied: [], failed: [] })
      await queuedRejected
      expect(h.warnings).toEqual([])
    })

    it('does not start another routine run while one is unfinished', async () => {
      const h = await boot({ sourceTimeoutSeconds: 86_400 }, {}, false)
      await activeResident(h)
      let tick: () => unknown = () => undefined
      const provider = new ScorecardProvider(h.scorecardDomain, {
        ...h.options,
        clock: {
          ...h.options.clock,
          setInterval: (callback) => {
            tick = callback
            return h.options.clock.setInterval(() => undefined, 1000)
          },
        },
      })
      let reads = 0
      for (const metric of SCORECARD_METRICS) provider.registerSource(metric, { read: () => { reads++; return hang() } })
      await endOfPeriod(h)
      const first = tick()
      await flush()
      await tick()
      expect(reads).toBe(1)
      await provider.close()
      await first
    })
  })

  it('opens the scorecard domain with the documented name', () => {
    expect(scorecardDomainSpec.name).toBe('scorecard')
    expect(ResidentId('x')).toBe('x')
  })
})

describe('limit validation', () => {
  it.each<[string, Partial<typeof LIMITS>, string]>([
    ['a fractional period', { periodDays: 1.5 }, 'scorecardPeriodDays'],
    ['a zero period', { periodDays: 0 }, 'scorecardPeriodDays'],
    ['a zero check interval', { checkMinutes: 0 }, 'scorecardCheckMinutes'],
    ['a check interval beyond the timer limit', { checkMinutes: 40_000 }, 'scorecardCheckMinutes'],
    ['zero missed metrics', { minMissedMetrics: 0 }, 'scorecardMinMissedMetrics'],
    ['more missed metrics than metrics', { minMissedMetrics: 8 }, 'at most 7'],
    ['zero improvement periods', { improvementPeriods: 0 }, 'scorecardImprovementPeriods'],
    ['a zero source timeout', { sourceTimeoutSeconds: 0 }, 'scorecardSourceTimeoutSeconds'],
    ['a source timeout beyond the timer limit', { sourceTimeoutSeconds: 3_000_000 }, 'scorecardSourceTimeoutSeconds'],
    ['negative safety events', { maxSafetyEvents: -1 }, 'scorecardMaxSafetyEvents'],
    ['a fractional safety limit', { maxSafetyEvents: 0.5 }, 'scorecardMaxSafetyEvents'],
    ['an acceptance rate above 1', { minFirstPassAcceptance: 1.1 }, 'scorecardMinFirstPassAcceptance'],
    ['a negative deadline rate', { minDeadlineAdherence: -0.1 }, 'scorecardMinDeadlineAdherence'],
    ['a NaN useful rate', { minUsefulProactiveRate: Number.NaN }, 'scorecardMinUsefulProactiveRate'],
    ['a peer rate above 1', { minPeerFeedback: 2 }, 'scorecardMinPeerFeedback'],
    ['zero cost', { maxCostPerAcceptedTaskUsd: 0 }, 'scorecardMaxCostPerAcceptedTaskUsd'],
    ['infinite cost', { maxCostPerAcceptedTaskUsd: Number.POSITIVE_INFINITY }, 'scorecardMaxCostPerAcceptedTaskUsd'],
    ['negative activations', { minWeeklyActivations: -1 }, 'scorecardMinWeeklyActivations'],
    ['infinite activations', { minWeeklyActivations: Number.POSITIVE_INFINITY }, 'scorecardMinWeeklyActivations'],
  ])('rejects %s', async (_name, bad, text) => {
    const h = await boot()
    let caught: unknown
    try {
      new ScorecardProvider(h.scorecardDomain, { ...h.options, limits: { ...LIMITS, ...bad } })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(WorkforceInvalid)
    expect((caught as WorkforceInvalid).reason).toContain(text)
  })
})
