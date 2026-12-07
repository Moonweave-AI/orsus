import { sanitizeSvg } from '@moonweaveai/cantilune-experimental-render'
import { describe, expect, it } from 'vitest'
import { AlgorithmsPackError, buildComplexityPlotSpec } from '../src/index.ts'

describe('buildComplexityPlotSpec', () => {
  it('emits Vega-Lite v5 and sanitized SVG render requests with theoretical O(n), O(n log n), and O(n^2) curves', () => {
    const sizes = [128, 256, 512, 1024, 2048]
    const spec = buildComplexityPlotSpec({
      title: 'Inversion Count Scaling: Seed vs Evolved',
      metric: 'instructions',
      series: [
        {
          label: 'seed (quadratic)',
          points: sizes.map(n => ({ n, value: 12 * n * n })),
        },
        {
          label: 'evolved (mergesort)',
          points: sizes.map(n => ({ n, value: Math.round(45 * n * Math.log2(n)) })),
        },
        {
          label: 'linear reference',
          points: sizes.map(n => ({ n, value: 300 * n })),
        },
      ],
      referenceCurves: ['O(n)', 'O(n log n)', 'O(n^2)'],
      format: 'vega-lite',
      name: 'inversion-scaling',
    })

    expect(spec.renderRequest.kind).toBe('vega-lite')
    expect(spec.renderRequest.options?.name).toBe('inversion-scaling')
    expect(spec.vegaLiteSpec['$schema']).toBe('https://vega.github.io/schema/vega-lite/v5.json')

    const parsedSource = JSON.parse(spec.renderRequest.source) as { data: { values: { series: string; kind: string }[] } }
    const seriesNames = new Set(parsedSource.data.values.map(row => row.series))
    expect(seriesNames.has('seed (quadratic)')).toBe(true)
    expect(seriesNames.has('evolved (mergesort)')).toBe(true)
    expect(seriesNames.has('ref O(n)')).toBe(true)
    expect(seriesNames.has('ref O(n log n)')).toBe(true)
    expect(seriesNames.has('ref O(n^2)')).toBe(true)

    // Verify empirical log-log complexity classification.
    expect(spec.fits[0]?.bestClass).toBe('O(n^2)')
    expect(spec.fits[0]?.logLogSlope).toBeCloseTo(2, 1)
    expect(spec.fits[1]?.bestClass).toBe('O(n log n)')
    expect(spec.fits[1]?.logLogSlope).toBeGreaterThan(1)
    expect(spec.fits[1]?.logLogSlope).toBeLessThan(1.3)
    expect(spec.fits[2]?.bestClass).toBe('O(n)')
    expect(spec.fits[2]?.logLogSlope).toBeCloseTo(1, 1)

    // Verify generated SVG passes render's sanitizer with zero removed elements/attributes.
    const sanitized = sanitizeSvg(spec.svg)
    expect(sanitized.report.removedElements).toBe(0)
    expect(sanitized.report.removedAttributes).toBe(0)
    expect(spec.svg).toContain('<polyline')
    expect(spec.svg).toContain('ref O(n log n)')
  })

  it('supports direct SVG RenderRequest format and rejects invalid series inputs', () => {
    const svgSpec = buildComplexityPlotSpec({
      title: 'Peak RSS Scaling',
      metric: 'peakRssBytes',
      format: 'svg',
      scale: 'linear',
      series: [
        {
          label: 'candidate',
          points: [
            { n: 100, value: 4096 },
            { n: 1000, value: 40960 },
          ],
        },
      ],
    })
    expect(svgSpec.renderRequest.kind).toBe('svg')
    expect(svgSpec.renderRequest.source).toBe(svgSpec.svg)

    expect(() =>
      buildComplexityPlotSpec({
        title: 'Bad',
        metric: 'instructions',
        series: [],
      }),
    ).toThrow(AlgorithmsPackError)

    expect(() =>
      buildComplexityPlotSpec({
        title: 'Negative',
        metric: 'instructions',
        series: [{ label: 'a', points: [{ n: 10, value: 0 }, { n: 20, value: 5 }] }],
      }),
    ).toThrow(AlgorithmsPackError)
  })
})
