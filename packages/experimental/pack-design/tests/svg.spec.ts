import { describe, expect, it } from 'vitest'
import { checkSvgAsset } from '../src/svg.ts'

const baseOptions = {
  maxSvgBytes: 65_536,
  maxSvgElements: 100,
}

describe('SVG asset and SVGO hygiene checker', () => {
  it('accepts clean 24x24 currentColor icon SVG', () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2">',
      '  <circle cx="11" cy="11" r="7" />',
      '  <path d="m20 20-3.5-3.5" />',
      '</svg>',
    ].join('\n')

    const result = checkSvgAsset(svg, {
      ...baseOptions,
      requireCurrentColor: true,
      expectedViewBox: '0 0 24 24',
    })
    expect(result.valid).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.metrics).toMatchObject({
      elementCount: 3,
      hasHardcodedColors: false,
      hasEditorMetadata: false,
      svgoRecommended: false,
      viewBox: { minX: 0, minY: 0, width: 24, height: 24 },
      width: 24,
      height: 24,
    })
  })

  it('rejects missing viewBox, scripts, inline event handlers, external references, and hardcoded icon colors', () => {
    const unsafe = [
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="24" height="48" onclick="x()">',
      '  <!-- created in inkscape -->',
      '  <script>alert(1)</script>',
      '  <image href="https://example.com/pixel.png" />',
      '  <path d="M0 0L24 24" stroke="#ff0000" />',
      '</svg>',
    ].join('\n')

    const result = checkSvgAsset(unsafe, {
      ...baseOptions,
      requireCurrentColor: true,
    })
    expect(result.valid).toBe(false)
    const codes = result.issues.map(issue => issue.code)
    expect(codes).toEqual(expect.arrayContaining([
      'SVG_MISSING_VIEWBOX',
      'SVG_SCRIPT_FORBIDDEN',
      'SVG_EVENT_HANDLER_FORBIDDEN',
      'SVG_EXTERNAL_REFERENCE',
      'SVG_EDITOR_METADATA',
      'SVG_HARDCODED_COLOR',
    ]))
    expect(result.metrics.svgoRecommended).toBe(true)
  })

  it('detects viewBox mismatch, aspect ratio drift, and size/element limits', () => {
    const svg = '<svg viewBox="0 0 16 16" width="32" height="16"><rect width="16" height="16"/></svg>'
    const mismatched = checkSvgAsset(svg, { ...baseOptions, expectedViewBox: '0 0 24 24' })
    expect(mismatched.valid).toBe(false)
    expect(mismatched.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'SVG_VIEWBOX_MISMATCH',
      'SVG_DIMENSION_ASPECT_MISMATCH',
    ]))

    const tinyLimits = checkSvgAsset(svg, { maxSvgBytes: 10, maxSvgElements: 1 })
    expect(tinyLimits.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'SVG_TOO_LARGE',
      'SVG_ELEMENT_LIMIT',
    ]))
  })
})
