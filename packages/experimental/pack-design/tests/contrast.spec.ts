import { describe, expect, it } from 'vitest'
import {
  apcaContrastLc,
  checkColorContrast,
  checkContrastBatch,
  compositeOver,
  formatHex,
  parseColor,
  wcagContrastRatio,
} from '../src/contrast.ts'
import { PackDesignError } from '../src/errors.ts'

describe('WCAG 2.1 and APCA color contrast checker', () => {
  it('parses hex, rgb/rgba, hsl/hsla, and DTCG sRGB color objects accurately', () => {
    expect(formatHex(parseColor('#fff'))).toBe('#ffffff')
    expect(formatHex(parseColor('#0f172a'))).toBe('#0f172a')
    expect(formatHex(parseColor('rgb(29, 78, 216)'))).toBe('#1d4ed8')
    expect(formatHex(parseColor('rgb(15 23 42 / 50%)'))).toBe('#0f172a')
    expect(parseColor('rgba(0, 0, 0, 0.5)').a).toBeCloseTo(0.5)
    expect(formatHex(parseColor('hsl(0, 100%, 50%)'))).toBe('#ff0000')
    expect(formatHex(parseColor({ colorSpace: 'srgb', components: [0, 0.5, 1] }))).toBe('#0080ff')
  })

  it('rejects malformed colors and non-sRGB DTCG objects without hex fallback', () => {
    expect(() => parseColor('rainbow')).toThrow(PackDesignError)
    expect(() => parseColor({ colorSpace: 'oklch', components: [0.5, 0.1, 220] })).toThrow(PackDesignError)
  })

  it('computes exact WCAG 2.1 ratios, alpha compositing, and polarity-aware APCA Lc', () => {
    const black = parseColor('#000000')
    const white = parseColor('#ffffff')
    expect(wcagContrastRatio(black, white)).toBeCloseTo(21, 5)
    expect(wcagContrastRatio(white, white)).toBeCloseTo(1, 5)

    // Dark text on light background gives positive APCA Lc; inverted gives negative APCA Lc.
    expect(apcaContrastLc(black, white)).toBeGreaterThan(100)
    expect(apcaContrastLc(white, black)).toBeLessThan(-100)

    // 50% black over white composites to mid-gray ~#808080.
    const blended = compositeOver(parseColor('rgba(0, 0, 0, 0.5)'), white)
    expect(blended.r).toBeCloseTo(127.5, 1)
    expect(wcagContrastRatio(parseColor('rgba(0, 0, 0, 0.5)'), white)).toBeCloseTo(3.95, 1)
  })

  it('reports concrete contrast ratios and failure reasons for failing pairs across AA/AAA and roles', () => {
    const batch = checkContrastBatch(
      [
        { name: 'body-pass', foreground: '#0f172a', background: '#ffffff', role: 'normal-text' },
        { name: 'muted-fail', foreground: '#9ca3af', background: '#ffffff', role: 'normal-text' },
        { name: 'large-pass', foreground: '#64748b', background: '#ffffff', role: 'large-text' },
      ],
      { wcagLevel: 'AA', minApcaBodyLc: 60, minApcaLargeLc: 45 },
    )

    expect(batch.passed).toBe(false)
    expect(batch.total).toBe(3)
    expect(batch.failedCount).toBe(1)
    expect(batch.failures[0]).toMatchObject({
      name: 'muted-fail',
      passed: false,
      wcagAA: false,
    })
    expect(batch.failures[0]?.wcagRatio).toBeLessThan(3)
    expect(batch.failures[0]?.failureReason).toContain('WCAG AA')
    expect(batch.failures[0]?.failureReason).toContain('APCA')

    const aaa = checkColorContrast(
      { name: 'aa-only-blue', foreground: '#1d4ed8', background: '#ffffff', role: 'normal-text' },
      { wcagLevel: 'AAA', minApcaBodyLc: 60, minApcaLargeLc: 45 },
    )
    expect(aaa.wcagAA).toBe(true)
    expect(aaa.wcagAAA).toBe(false)
    expect(aaa.passed).toBe(false)
  })
})
