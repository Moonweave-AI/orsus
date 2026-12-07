/**
 * Complexity plot specification generator emitting Vega-Lite v5 and standalone SVG `RenderRequest`
 * payloads for `ctx.render`, overlaying empirical scaling measurements against theoretical complexity curves.
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/complexity-plot
 */

import type { RenderFormat, RenderRequest } from '@moonweaveai/cantilune-experimental-render'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import { AlgorithmsPackError } from './errors.ts'

/** Canonical asymptotic complexity reference classes. */
export type ComplexityClass = 'O(1)' | 'O(log n)' | 'O(n)' | 'O(n log n)' | 'O(n^2)' | 'O(n^3)'

/** Metric plotted along the vertical axis of a complexity scaling chart. */
export type ComplexityMetric = 'instructions' | 'peakRssBytes' | 'wallClockMs'

/** One empirical scaling observation `(n, value)`. */
export interface ComplexityPoint {
  /** Positive input size `n`. */
  readonly n: number
  /** Positive measured metric value (retired instructions, peak RSS bytes, or wall-clock ms). */
  readonly value: number
}

/** Named empirical scaling series (for example `"seed (O(n^2))"` or `"evolved (O(n log n))"`). */
export interface ComplexitySeries {
  /** Legend label identifying the implementation or variant. */
  readonly label: string
  /** Measured `(n, value)` points; at least two distinct positive sizes are required. */
  readonly points: readonly ComplexityPoint[]
}

/** Input to {@link buildComplexityPlotSpec}. */
export interface ComplexityPlotRequest {
  /** Chart title displayed above the plot. */
  readonly title: string
  /** Measured metric displayed on the vertical axis. */
  readonly metric: ComplexityMetric
  /** One or more empirical series to compare. */
  readonly series: readonly ComplexitySeries[]
  /** Theoretical reference curves overlaid on the plot; defaults to `['O(n)', 'O(n log n)', 'O(n^2)']`. */
  readonly referenceCurves?: readonly ComplexityClass[] | undefined
  /** Primary `RenderRequest.kind` to emit (`'vega-lite'` default or `'svg'`). */
  readonly format?: 'vega-lite' | 'svg' | undefined
  /** Axis scale (`'log'` default for asymptotic slope inspection, or `'linear'`). */
  readonly scale?: 'log' | 'linear' | undefined
  /** Chart width in pixels (default `720`). */
  readonly width?: number | undefined
  /** Chart height in pixels (default `420`). */
  readonly height?: number | undefined
  /** Output format requested from `ctx.render` (`'svg'` or `'png'`). */
  readonly outputFormat?: RenderFormat | undefined
  /** Optional output filename stem passed to `ctx.render`. */
  readonly name?: string | undefined
}

/** Empirical complexity fit estimated from a series' `(n, value)` measurements. */
export interface ComplexityFit {
  /** Series label. */
  readonly label: string
  /** Log-log OLS exponent `alpha` where `value ~ c * n^alpha`. */
  readonly logLogSlope: number
  /** Closest matching theoretical class by normalized residual error. */
  readonly bestClass: ComplexityClass
  /** Coefficient of determination `R^2` in log-log space (or `1` for constant series). */
  readonly rSquared: number
}

/** One data row in the emitted Vega-Lite specification. */
export interface ComplexityPlotDatum {
  /** Input size `n`. */
  readonly n: number
  /** Metric value (empirical or calibrated theoretical reference). */
  readonly value: number
  /** Series or theoretical curve label. */
  readonly series: string
  /** Whether the row is an empirical measurement or theoretical reference curve. */
  readonly kind: 'empirical' | 'theoretical'
}

/** Output of {@link buildComplexityPlotSpec}. */
export interface ComplexityPlotSpec {
  /** Ready-to-submit request for `ctx.render.render(spec.renderRequest)`. */
  readonly renderRequest: RenderRequest
  /** Structured Vega-Lite v5 specification object. */
  readonly vegaLiteSpec: Readonly<Record<string, unknown>>
  /** Self-contained, script-free SVG chart string. */
  readonly svg: string
  /** Empirical complexity fits for each input series. */
  readonly fits: readonly ComplexityFit[]
}

const DEFAULT_REFERENCE_CURVES: readonly ComplexityClass[] = ['O(n)', 'O(n log n)', 'O(n^2)']
const ALL_COMPLEXITY_CLASSES: readonly ComplexityClass[] = ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)', 'O(n^2)', 'O(n^3)']
const EMPIRICAL_PALETTE: readonly string[] = ['#2563eb', '#059669', '#dc2626', '#7c3aed', '#d97706']
const THEORETICAL_PALETTE: readonly string[] = ['#64748b', '#94a3b8', '#475569', '#334155', '#0f172a', '#cbd5e1']

function failPlot(message: string): never {
  throw new AlgorithmsPackError(`pack-algorithms complexity plot: ${message}`, 'ALGORITHMS_SPEC_INVALID')
}

function basisValue(klass: ComplexityClass, n: number): number {
  switch (klass) {
    case 'O(1)':
      return 1
    case 'O(log n)':
      return Math.max(1, Math.log2(n))
    case 'O(n)':
      return n
    case 'O(n log n)':
      return n * Math.max(1, Math.log2(n))
    case 'O(n^2)':
      return n * n
    case 'O(n^3)':
      return n * n * n
    default:
      return assertNever(klass, 'basisValue')
  }
}

function metricAxisTitle(metric: ComplexityMetric): string {
  switch (metric) {
    case 'instructions':
      return 'Retired instructions (perf stat)'
    case 'peakRssBytes':
      return 'Peak RSS (bytes)'
    case 'wallClockMs':
      return 'Wall-clock time (ms, secondary)'
    default:
      return assertNever(metric, 'metricAxisTitle')
  }
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/** Estimate log-log slope, R², and best-matching theoretical class for one empirical series. */
function fitSeries(series: ComplexitySeries): ComplexityFit {
  const sorted = [...series.points].sort((a, b) => a.n - b.n)
  const xs = sorted.map(point => Math.log(point.n))
  const ys = sorted.map(point => Math.log(point.value))
  const meanX = xs.reduce((sum, x) => sum + x, 0) / xs.length
  const meanY = ys.reduce((sum, y) => sum + y, 0) / ys.length

  let cov = 0
  let varX = 0
  let varY = 0
  for (let i = 0; i < xs.length; i += 1) {
    const dx = (xs[i] ?? 0) - meanX
    const dy = (ys[i] ?? 0) - meanY
    cov += dx * dy
    varX += dx * dx
    varY += dy * dy
  }

  const logLogSlope = varX > 0 ? cov / varX : 0
  let rSquared = 1
  if (varY > 1e-12 && varX > 0) {
    const intercept = meanY - logLogSlope * meanX
    let ssRes = 0
    for (let i = 0; i < xs.length; i += 1) {
      const pred = intercept + logLogSlope * (xs[i] ?? 0)
      const diff = (ys[i] ?? 0) - pred
      ssRes += diff * diff
    }
    rSquared = Math.max(0, Math.min(1, 1 - ssRes / varY))
  }

  // Pick the theoretical basis whose multiplicative constant `c` minimizes log-space squared error.
  let bestClass: ComplexityClass = 'O(n)'
  let bestLoss = Number.POSITIVE_INFINITY
  for (const klass of ALL_COMPLEXITY_CLASSES) {
    const logRatios = sorted.map(point => Math.log(point.value / basisValue(klass, point.n)))
    const meanLogC = logRatios.reduce((sum, ratio) => sum + ratio, 0) / logRatios.length
    const loss = logRatios.reduce((sum, ratio) => sum + (ratio - meanLogC) ** 2, 0)
    if (loss < bestLoss) {
      bestLoss = loss
      bestClass = klass
    }
  }

  return {
    label: series.label,
    logLogSlope: Number(logLogSlope.toFixed(4)),
    bestClass,
    rSquared: Number(rSquared.toFixed(4)),
  }
}

/** Build a self-contained, sanitized SVG chart of empirical series and theoretical reference curves. */
function buildSvgChart(input: {
  readonly title: string
  readonly yTitle: string
  readonly width: number
  readonly height: number
  readonly scale: 'log' | 'linear'
  readonly empirical: readonly ComplexitySeries[]
  readonly theoretical: readonly ComplexitySeries[]
}): string {
  const padLeft = 78
  const padRight = 180
  const padTop = 44
  const padBottom = 52
  const plotW = Math.max(60, input.width - padLeft - padRight)
  const plotH = Math.max(60, input.height - padTop - padBottom)

  const allPoints = [
    ...input.empirical.flatMap(series => series.points),
    ...input.theoretical.flatMap(series => series.points),
  ]
  const tx = (n: number): number => (input.scale === 'log' ? Math.log10(n) : n)
  const ty = (v: number): number => (input.scale === 'log' ? Math.log10(v) : v)

  const xs = allPoints.map(point => tx(point.n))
  const ys = allPoints.map(point => ty(point.value))
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = maxX > minX ? maxX - minX : 1
  const spanY = maxY > minY ? maxY - minY : 1

  const px = (n: number): number => padLeft + ((tx(n) - minX) / spanX) * plotW
  const py = (v: number): number => padTop + plotH - ((ty(v) - minY) / spanY) * plotH

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${input.width}" height="${input.height}" viewBox="0 0 ${input.width} ${input.height}" role="img" aria-label="${escapeXml(input.title)}">`,
    `  <rect x="0" y="0" width="${input.width}" height="${input.height}" fill="#ffffff" />`,
    `  <text x="${padLeft + plotW / 2}" y="24" text-anchor="middle" font-family="sans-serif" font-size="14" font-weight="600" fill="#0f172a">${escapeXml(input.title)}</text>`,
    `  <rect x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1" />`,
  ]

  for (let tick = 0; tick <= 4; tick += 1) {
    const frac = tick / 4
    const yPos = padTop + plotH - frac * plotH
    const yRaw = minY + frac * spanY
    const yVal = input.scale === 'log' ? 10 ** yRaw : yRaw
    lines.push(`  <line x1="${padLeft}" y1="${yPos.toFixed(1)}" x2="${padLeft + plotW}" y2="${yPos.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />`)
    lines.push(`  <text x="${padLeft - 8}" y="${(yPos + 4).toFixed(1)}" text-anchor="end" font-family="monospace" font-size="10" fill="#475569">${yVal.toExponential(1)}</text>`)

    const xPos = padLeft + frac * plotW
    const xRaw = minX + frac * spanX
    const xVal = input.scale === 'log' ? 10 ** xRaw : xRaw
    lines.push(`  <line x1="${xPos.toFixed(1)}" y1="${padTop}" x2="${xPos.toFixed(1)}" y2="${padTop + plotH}" stroke="#e2e8f0" stroke-width="1" />`)
    lines.push(`  <text x="${xPos.toFixed(1)}" y="${padTop + plotH + 16}" text-anchor="middle" font-family="monospace" font-size="10" fill="#475569">${Math.round(xVal)}</text>`)
  }

  lines.push(`  <text x="${padLeft + plotW / 2}" y="${input.height - 12}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#334155">Input size n (${input.scale} scale)</text>`)
  lines.push(`  <text x="16" y="${padTop + plotH / 2}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#334155" transform="rotate(-90 16 ${padTop + plotH / 2})">${escapeXml(input.yTitle)}</text>`)

  input.theoretical.forEach((series, index) => {
    const color = THEORETICAL_PALETTE[index % THEORETICAL_PALETTE.length] ?? '#64748b'
    const coords = [...series.points]
      .sort((a, b) => a.n - b.n)
      .map(point => `${px(point.n).toFixed(1)},${py(point.value).toFixed(1)}`)
      .join(' ')
    lines.push(`  <polyline fill="none" stroke="${color}" stroke-width="1.5" stroke-dasharray="5 4" points="${coords}" />`)
  })

  input.empirical.forEach((series, index) => {
    const color = EMPIRICAL_PALETTE[index % EMPIRICAL_PALETTE.length] ?? '#2563eb'
    const sorted = [...series.points].sort((a, b) => a.n - b.n)
    const coords = sorted.map(point => `${px(point.n).toFixed(1)},${py(point.value).toFixed(1)}`).join(' ')
    lines.push(`  <polyline fill="none" stroke="${color}" stroke-width="2.4" points="${coords}" />`)
    for (const point of sorted) {
      lines.push(`  <circle cx="${px(point.n).toFixed(1)}" cy="${py(point.value).toFixed(1)}" r="3.5" fill="${color}" />`)
    }
  })

  // Legend column on the right.
  let legendY = padTop + 14
  const legendX = padLeft + plotW + 14
  input.empirical.forEach((series, index) => {
    const color = EMPIRICAL_PALETTE[index % EMPIRICAL_PALETTE.length] ?? '#2563eb'
    lines.push(`  <line x1="${legendX}" y1="${legendY - 3}" x2="${legendX + 18}" y2="${legendY - 3}" stroke="${color}" stroke-width="2.4" />`)
    lines.push(`  <text x="${legendX + 24}" y="${legendY}" font-family="sans-serif" font-size="10" fill="#0f172a">${escapeXml(series.label)}</text>`)
    legendY += 18
  })
  input.theoretical.forEach((series, index) => {
    const color = THEORETICAL_PALETTE[index % THEORETICAL_PALETTE.length] ?? '#64748b'
    lines.push(`  <line x1="${legendX}" y1="${legendY - 3}" x2="${legendX + 18}" y2="${legendY - 3}" stroke="${color}" stroke-width="1.5" stroke-dasharray="5 4" />`)
    lines.push(`  <text x="${legendX + 24}" y="${legendY}" font-family="sans-serif" font-size="10" fill="#475569">${escapeXml(series.label)}</text>`)
    legendY += 18
  })

  lines.push('</svg>')
  return `${lines.join('\n')}\n`
}

/**
 * Generate Vega-Lite v5 and standalone SVG complexity scaling plot specifications comparing empirical
 * measurements against calibrated theoretical reference curves (`O(n)`, `O(n log n)`, `O(n^2)`, etc.),
 * packaged as a {@link RenderRequest} for `ctx.render`.
 * @param request - title, metric, empirical series, optional theoretical reference curves, and dimensions.
 * @returns render request, Vega-Lite spec, standalone SVG, and per-series complexity fits.
 * @throws AlgorithmsPackError `ALGORITHMS_SPEC_INVALID` when series or points are empty, non-positive, or malformed.
 */
export function buildComplexityPlotSpec(request: ComplexityPlotRequest): ComplexityPlotSpec {
  if (request.title.trim().length === 0) failPlot('title must not be empty')
  if (request.series.length === 0) failPlot('series must contain at least one empirical series')

  const width = request.width ?? 720
  const height = request.height ?? 420
  if (!Number.isInteger(width) || width < 120) failPlot('width must be an integer >= 120')
  if (!Number.isInteger(height) || height < 120) failPlot('height must be an integer >= 120')

  const scale = request.scale ?? 'log'
  const format = request.format ?? 'vega-lite'
  const referenceCurves = request.referenceCurves ?? DEFAULT_REFERENCE_CURVES

  const seenLabels = new Set<string>()
  const allSizes = new Set<number>()
  let anchorPoint: ComplexityPoint | undefined

  for (const series of request.series) {
    const label = series.label.trim()
    if (label.length === 0) failPlot('every series must have a non-empty label')
    if (seenLabels.has(label)) failPlot(`duplicate series label "${label}"`)
    seenLabels.add(label)
    if (series.points.length < 2) failPlot(`series "${label}" must contain at least 2 points`)

    const seriesSizes = new Set<number>()
    for (const point of series.points) {
      if (!Number.isFinite(point.n) || point.n <= 0) failPlot(`series "${label}" has non-positive input size n=${point.n}`)
      if (!Number.isFinite(point.value) || point.value <= 0) failPlot(`series "${label}" has non-positive metric value=${point.value}`)
      seriesSizes.add(point.n)
      allSizes.add(point.n)
      if (anchorPoint === undefined || point.n < anchorPoint.n) {
        anchorPoint = point
      }
    }
    if (seriesSizes.size < 2) failPlot(`series "${label}" must contain at least 2 distinct input sizes`)
  }

  const sortedSizes = [...allSizes].sort((a, b) => a - b)
  const anchor = anchorPoint ?? { n: sortedSizes[0] ?? 1, value: 1 }

  // Anchor each theoretical reference curve to the smallest measured `(n, value)` point for visual slope comparison.
  const theoreticalSeries: ComplexitySeries[] = referenceCurves.map((klass) => {
    const scaleFactor = anchor.value / basisValue(klass, anchor.n)
    return {
      label: `ref ${klass}`,
      points: sortedSizes.map(n => ({
        n,
        value: Number((scaleFactor * basisValue(klass, n)).toPrecision(6)),
      })),
    }
  })

  const values: ComplexityPlotDatum[] = [
    ...request.series.flatMap(series =>
      [...series.points]
        .sort((a, b) => a.n - b.n)
        .map((point): ComplexityPlotDatum => ({
          n: point.n,
          value: point.value,
          series: series.label,
          kind: 'empirical',
        })),
    ),
    ...theoreticalSeries.flatMap(series =>
      series.points.map((point): ComplexityPlotDatum => ({
        n: point.n,
        value: point.value,
        series: series.label,
        kind: 'theoretical',
      })),
    ),
  ]

  const yTitle = metricAxisTitle(request.metric)
  const vegaLiteSpec: Readonly<Record<string, unknown>> = {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
    title: request.title,
    width,
    height,
    data: { values },
    mark: { type: 'line', point: true },
    encoding: {
      x: {
        field: 'n',
        type: 'quantitative',
        scale: { type: scale },
        title: `Input size n (${scale})`,
      },
      y: {
        field: 'value',
        type: 'quantitative',
        scale: { type: scale },
        title: yTitle,
      },
      color: {
        field: 'series',
        type: 'nominal',
        title: 'Series',
      },
      strokeDash: {
        field: 'kind',
        type: 'nominal',
        scale: { domain: ['empirical', 'theoretical'], range: [[1, 0], [6, 4]] },
        legend: null,
      },
    },
  }

  const svg = buildSvgChart({
    title: request.title,
    yTitle,
    width,
    height,
    scale,
    empirical: request.series,
    theoretical: theoreticalSeries,
  })

  const fits = request.series.map(fitSeries)

  const renderRequest: RenderRequest = {
    kind: format,
    source: format === 'vega-lite' ? `${JSON.stringify(vegaLiteSpec, null, 2)}\n` : svg,
    options: {
      format: request.outputFormat ?? 'svg',
      width,
      height,
      ...(request.name === undefined ? {} : { name: request.name }),
    },
  }

  return {
    renderRequest,
    vegaLiteSpec,
    svg,
    fits,
  }
}
