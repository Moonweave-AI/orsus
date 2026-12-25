/**
 * Prometheus against a real local server. Runs only when `PROMETHEUS_URL` is set
 * (the local test instance runs without sign-in and scrapes itself).
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { prometheus } from '../../src/apps/prometheus.ts'
import { appContext, run } from '../support/app-server.ts'

const env = (name: string): string => process.env[name] ?? ''

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

const RuntimeInfoEnvelope = z.object({
  status: z.literal('success'),
  data: z.object({
    reloadConfigSuccess: z.boolean(),
    lastConfigTime: z.string().min(1),
  }),
})

const HistogramSummary = z.object({
  count: z.string(),
  sum: z.string(),
  bucketCount: z.number().int().nonnegative(),
})

const VectorRow = z.object({
  metric: z.record(z.string(), z.string()),
  at: z.string(),
  value: z.string(),
  histogram: HistogramSummary.optional(),
})

const VectorOutput = z.object({
  resultType: z.literal('vector'),
  result: z.array(VectorRow),
})

const MatrixSample = z.object({
  at: z.string(),
  value: z.string(),
  histogram: HistogramSummary.optional(),
})

const MatrixSeries = z.object({
  metric: z.record(z.string(), z.string()),
  samples: z.array(MatrixSample),
})

const InstantMatrixOutput = z.object({
  resultType: z.literal('matrix'),
  result: z.array(MatrixSeries),
})

const RangeMatrixOutput = z.object({
  resultType: z.literal('matrix'),
  series: z.array(MatrixSeries),
})

const TargetsOutput = z.object({
  active: z.array(z.object({
    pool: z.string(),
    url: z.string(),
    health: z.string(),
    lastScrape: z.string(),
    lastError: z.string(),
    labels: z.record(z.string(), z.string()),
  })),
  dropped: z.array(z.record(z.string(), z.string())),
})

/** Direct read of `/api/v1/status/runtimeinfo` to confirm config reload took effect on the server. */
async function readRuntimeInfo(): Promise<{ readonly reloadConfigSuccess: boolean; readonly lastConfigTime: string }> {
  const base = env('PROMETHEUS_URL').replace(/\/+$/u, '')
  const response = await fetch(`${base}/api/v1/status/runtimeinfo`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Prometheus runtimeinfo failed with status ${String(response.status)}`)
  return RuntimeInfoEnvelope.parse(await response.json()).data
}

describe.skipIf(env('PROMETHEUS_URL') === '')('a real Prometheus server', () => {
  const baseUrl = (): string => env('PROMETHEUS_URL').replace(/\/+$/u, '')
  const context = (maxItems = 50, url = baseUrl()) => appContext(prometheus, { baseUrl: url, method: 'none', maxItems })

  it('checks connection, covers every read and reload write, limits, presentation, not-found, and polling', async () => {
    const expectedHost = new URL(baseUrl()).host
    const checked = await prometheus.check(context())
    expect(checked.account).toBe(expectedHost)
    expect(checked.version).toMatch(/^\d+\.\d+\.\d+/u)

    // metrics.query: vector and matrix (float + native histogram), scalar, string, options, empty, and syntax error.
    const vectorUp = await run(prometheus, 'metrics.query', { query: 'up', timeout: '5s' }, context())
    expect(vectorUp.more).toBe(false)
    const vectorUpParsed = VectorOutput.parse(vectorUp.data)
    expect(vectorUpParsed.result).toHaveLength(1)
    expect(vectorUpParsed.result[0]?.metric).toMatchObject({ __name__: 'up', job: 'prometheus' })
    expect(vectorUpParsed.result[0]?.value).toBe('1')

    const atIso = await run(prometheus, 'metrics.query', { query: 'up', time: new Date().toISOString() }, context())
    expect(VectorOutput.parse(atIso.data).result[0]?.value).toBe('1')

    const atUnix = await run(prometheus, 'metrics.query', { query: 'up', time: String(Math.floor(Date.now() / 1000)) }, context())
    expect(VectorOutput.parse(atUnix.data).result[0]?.value).toBe('1')

    const histogramVector = await run(
      prometheus, 'metrics.query', { query: 'prometheus_engine_query_duration_histogram_seconds' }, context(),
    )
    const histogramVectorParsed = VectorOutput.parse(histogramVector.data)
    expect(histogramVectorParsed.result.length).toBeGreaterThan(0)
    const firstHist = histogramVectorParsed.result[0]
    expect(firstHist?.metric['__name__']).toBe('prometheus_engine_query_duration_histogram_seconds')
    expect(firstHist?.value).toMatch(/^histogram\(count=.+, sum=.+\)$/u)
    expect(firstHist?.histogram).toBeDefined()

    // Broad selector mixes float series and native histograms on Prometheus 3.x and tests maxItems/more truncation.
    const broadQuery = await run(prometheus, 'metrics.query', { query: '{job="prometheus"}' }, context(5))
    expect(broadQuery.more).toBe(true)
    expect(VectorOutput.parse(broadQuery.data).result).toHaveLength(5)

    const matrixInstant = await run(prometheus, 'metrics.query', { query: 'up[2m]' }, context())
    const matrixInstantParsed = InstantMatrixOutput.parse(matrixInstant.data)
    expect(matrixInstantParsed.result[0]?.metric).toMatchObject({ __name__: 'up', job: 'prometheus' })
    expect(matrixInstantParsed.result[0]?.samples.some(sample => sample.value === '1')).toBe(true)

    const histogramMatrixInstant = await run(
      prometheus, 'metrics.query', { query: 'prometheus_engine_query_duration_histogram_seconds[2m]' }, context(),
    )
    const histogramMatrixParsed = InstantMatrixOutput.parse(histogramMatrixInstant.data)
    expect(histogramMatrixParsed.result.length).toBeGreaterThan(0)
    expect(histogramMatrixParsed.result.every(series =>
      series.samples.length > 0 && series.samples.every(sample => /^histogram\(count=.+, sum=.+\)$/u.test(sample.value)),
    )).toBe(true)

    const scalarResult = await run(prometheus, 'metrics.query', { query: '1' }, context())
    expect(scalarResult.data).toMatchObject({ resultType: 'scalar', result: { value: '1' } })

    const stringResult = await run(prometheus, 'metrics.query', { query: '"hello"' }, context())
    expect(stringResult.data).toMatchObject({ resultType: 'string', result: { value: 'hello' } })

    const emptyVector = await run(prometheus, 'metrics.query', { query: 'up{job="nonexistent_job"}' }, context())
    expect(emptyVector).toEqual({ more: false, data: { resultType: 'vector', result: [] } })

    await expect(run(prometheus, 'metrics.query', { query: 'up[' }, context())).rejects.toMatchObject({
      code: 'INTEGRATION_FAILED',
      problem: 'rejected',
      status: 400,
    })

    // metrics.range: float matrix (RFC 3339 and Unix), native histogram matrix, mixed truncation, and bad step rejection.
    const nowMs = Date.now()
    const startIso = new Date(nowMs - 120_000).toISOString()
    const endIso = new Date(nowMs).toISOString()
    const rangeUp = await run(
      prometheus, 'metrics.range', { query: 'up', start: startIso, end: endIso, step: '30s', timeout: '5s' }, context(),
    )
    expect(rangeUp.more).toBe(false)
    const rangeUpParsed = RangeMatrixOutput.parse(rangeUp.data)
    expect(rangeUpParsed.series).toHaveLength(1)
    expect(rangeUpParsed.series[0]?.metric).toMatchObject({ __name__: 'up', job: 'prometheus' })
    expect(rangeUpParsed.series[0]?.samples.some(sample => sample.value === '1')).toBe(true)

    const nowSec = Math.floor(nowMs / 1000)
    const rangeUnix = await run(
      prometheus, 'metrics.range', { query: 'up', start: String(nowSec - 120), end: String(nowSec), step: '60s' }, context(),
    )
    expect(RangeMatrixOutput.parse(rangeUnix.data).series[0]?.metric['__name__']).toBe('up')

    const rangeHistogram = await run(
      prometheus,
      'metrics.range',
      { query: 'prometheus_engine_query_duration_histogram_seconds', start: startIso, end: endIso, step: '30s' },
      context(),
    )
    const rangeHistogramParsed = RangeMatrixOutput.parse(rangeHistogram.data)
    expect(rangeHistogramParsed.series.length).toBeGreaterThan(0)
    expect(rangeHistogramParsed.series.every(series =>
      series.samples.length > 0 && series.samples.every(sample => /^histogram\(count=.+, sum=.+\)$/u.test(sample.value)),
    )).toBe(true)

    const rangeMixed = await run(
      prometheus, 'metrics.range', { query: '{job="prometheus"}', start: startIso, end: endIso, step: '60s' }, context(5),
    )
    expect(rangeMixed.more).toBe(true)
    expect(RangeMatrixOutput.parse(rangeMixed.data).series).toHaveLength(5)

    await expect(run(
      prometheus, 'metrics.range', { query: 'up', start: startIso, end: endIso, step: '0s' }, context(),
    )).rejects.toMatchObject({ problem: 'rejected', status: 400 })

    // series.find: single matcher, multiple matchers, non-matching selector, and truncation.
    const seriesUp = await run(prometheus, 'series.find', { match: ['up'], start: startIso, end: endIso }, context())
    expect(seriesUp.more).toBe(false)
    const seriesUpRows = z.array(z.record(z.string(), z.string())).parse(seriesUp.data)
    expect(seriesUpRows.some(row => row['__name__'] === 'up' && row['job'] === 'prometheus')).toBe(true)

    const seriesMulti = await run(prometheus, 'series.find', { match: ['up', 'prometheus_build_info'] }, context())
    const seriesMultiRows = z.array(z.record(z.string(), z.string())).parse(seriesMulti.data)
    expect(seriesMultiRows.some(row => row['__name__'] === 'up')).toBe(true)
    expect(seriesMultiRows.some(row => row['__name__'] === 'prometheus_build_info' && row['version'] === checked.version)).toBe(true)

    const seriesEmpty = await run(prometheus, 'series.find', { match: ['nonexistent_metric_check'] }, context())
    expect(seriesEmpty).toEqual({ more: false, data: [] })

    const seriesClipped = await run(prometheus, 'series.find', { match: ['{job="prometheus"}'] }, context(5))
    expect(seriesClipped.more).toBe(true)
    expect(seriesClipped.data).toHaveLength(5)
    const seriesAll = await run(prometheus, 'series.find', { match: ['{job="prometheus"}'] }, context(5_000))
    expect(seriesAll.more).toBe(false)
    expect((seriesAll.data as readonly unknown[]).length).toBeGreaterThan(50)

    // labels.list: unfiltered, filtered by match[], and truncation.
    const allLabels = await run(prometheus, 'labels.list', {}, context(200))
    expect(allLabels.more).toBe(false)
    expect(allLabels.data).toEqual(expect.arrayContaining(['__name__', 'instance', 'job']))
    const clippedLabels = await run(prometheus, 'labels.list', {}, context(5))
    expect(clippedLabels.more).toBe(true)
    expect(clippedLabels.data).toHaveLength(5)

    const upLabels = await run(prometheus, 'labels.list', { match: ['up'] }, context())
    expect(upLabels.data).toEqual(expect.arrayContaining(['__name__', 'instance', 'job']))

    // labels.values: job, __name__ (with truncation), filtered by match[], and unknown label returns empty list (HTTP 200).
    const jobValues = await run(prometheus, 'labels.values', { name: 'job' }, context())
    expect(jobValues).toEqual({ more: false, data: ['prometheus'] })

    const filteredJobValues = await run(prometheus, 'labels.values', { name: 'job', match: ['up'] }, context())
    expect(filteredJobValues).toEqual({ more: false, data: ['prometheus'] })

    const clippedNames = await run(prometheus, 'labels.values', { name: '__name__' }, context(10))
    expect(clippedNames.more).toBe(true)
    expect(clippedNames.data).toHaveLength(10)
    const allNames = await run(prometheus, 'labels.values', { name: '__name__' }, context(5_000))
    expect(allNames.more).toBe(false)
    expect(allNames.data).toEqual(expect.arrayContaining(['up', 'prometheus_build_info']))

    const missingLabel = await run(prometheus, 'labels.values', { name: 'nonexistent_label_check' }, context())
    expect(missingLabel).toEqual({ more: false, data: [] })

    // alerts.list and rules.list (this test server runs without rule files, so both return empty lists).
    for (const state of ['all', 'firing', 'pending'] as const) {
      await expect(run(prometheus, 'alerts.list', { state }, context())).resolves.toEqual({ more: false, data: [] })
    }
    await expect(run(prometheus, 'rules.list', {}, context())).resolves.toEqual({ more: false, data: [] })
    await expect(run(prometheus, 'rules.list', { type: 'alert' }, context())).resolves.toEqual({ more: false, data: [] })
    await expect(run(prometheus, 'rules.list', { type: 'record' }, context())).resolves.toEqual({ more: false, data: [] })

    // targets.list: active, dropped, and any.
    const activeTargets = await run(prometheus, 'targets.list', { state: 'active' }, context())
    expect(activeTargets.more).toBe(false)
    const activeParsed = TargetsOutput.parse(activeTargets.data)
    expect(activeParsed.dropped).toEqual([])
    expect(activeParsed.active).toHaveLength(1)
    expect(activeParsed.active[0]).toMatchObject({
      pool: 'prometheus',
      url: 'http://localhost:9090/metrics',
      health: 'up',
      lastError: '',
      labels: { job: 'prometheus' },
    })

    await expect(run(prometheus, 'targets.list', { state: 'dropped' }, context())).resolves.toEqual({
      more: false,
      data: { active: [], dropped: [] },
    })
    const anyTargets = await run(prometheus, 'targets.list', { state: 'any' }, context())
    const anyParsed = TargetsOutput.parse(anyTargets.data)
    expect(anyParsed.active[0]).toMatchObject({ pool: 'prometheus', health: 'up' })
    expect(anyParsed.dropped).toEqual([])

    // Write operation (config.reload) with read-back via runtimeinfo lastConfigTime and reload-success metric.
    const beforeReload = await readRuntimeInfo()
    // Prometheus formats lastConfigTime at whole-second precision.
    await new Promise((resolve) => { setTimeout(resolve, 1_100) })
    const reloaded = await run(prometheus, 'config.reload', {}, context())
    expect(reloaded.preview).toBe('Reload Prometheus configuration on the connected server')
    expect(reloaded.data).toEqual({ reloaded: true })
    const afterReload = await readRuntimeInfo()
    expect(afterReload.reloadConfigSuccess).toBe(true)
    expect(Date.parse(afterReload.lastConfigTime)).toBeGreaterThan(Date.parse(beforeReload.lastConfigTime))

    const reloadMetric = await run(prometheus, 'metrics.query', { query: 'prometheus_config_last_reload_successful' }, context())
    expect(VectorOutput.parse(reloadMetric.data).result[0]?.value).toBe('1')

    // Not-found: missing subpath on the live server returns plain-text 404.
    const wrongSubpath = context(50, `${baseUrl()}/nonexistent-prefix`)
    await expect(prometheus.check(wrongSubpath)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(prometheus, 'metrics.query', { query: 'up' }, wrongSubpath)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })

    // Automation polling: first poll returns empty with a cursor; second poll with no new alerts returns empty.
    const firstPoll = await prometheus.events?.poll?.(context(), undefined)
    expect(firstPoll?.events).toEqual([])
    expect(firstPoll?.cursor).toBe('[]')
    const secondPoll = await prometheus.events?.poll?.(context(), firstPoll?.cursor)
    expect(secondPoll?.events).toEqual([])
    expect(secondPoll?.cursor).toBe('[]')

    // Presentation: run every live view and verify every declared result-form field on returned rows.
    const { presentation } = prometheus
    expect(presentation).toBeDefined()
    if (presentation !== undefined) {
      expect(presentation.scope).toBeUndefined()
      for (const view of presentation.views) {
        const out = await run(prometheus, view.operation, view.input, context())
        const form = presentation.results[view.operation]
        expect(form, `missing result form for ${view.operation}`).toBeDefined()
        if (form === undefined) continue
        const container = 'rows' in form && form.rows !== undefined
          ? readField(out.data, form.rows)
          : out.data
        expect(Array.isArray(container), `view ${view.id} did not return a row array`).toBe(true)
        const rows = container as readonly unknown[]
        if (view.id === 'targets') expect(rows.length).toBeGreaterThan(0)
        for (const row of rows) {
          for (const field of resultFields(form)) {
            expect(readField(row, field), `view ${view.id} (${view.operation}) missing ${field}`).toBeDefined()
          }
        }
      }

      const liveReadResults: Readonly<Record<string, readonly unknown[]>> = {
        'metrics.query': [vectorUp.data, histogramVector.data],
        'metrics.range': [rangeUp.data, rangeHistogram.data],
        'series.find': [seriesUp.data],
        'labels.list': [allLabels.data],
        'labels.values': [jobValues.data],
        'targets.list': [activeTargets.data],
      }
      for (const [opId, samples] of Object.entries(liveReadResults)) {
        const form = presentation.results[opId]
        expect(form, `missing result form for ${opId}`).toBeDefined()
        if (form === undefined) continue
        for (const sample of samples) {
          const container = 'rows' in form && form.rows !== undefined ? readField(sample, form.rows) : sample
          expect(Array.isArray(container) && container.length > 0, `${opId} returned no rows`).toBe(true)
          const row = (container as readonly unknown[])[0]
          for (const field of resultFields(form)) {
            expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
          }
        }
      }
    }
  })
})
