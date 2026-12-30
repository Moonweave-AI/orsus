import { describe, expect, it } from 'vitest'
import { clampWidth, computeColumns, defaultRightbarWidth, rightbarMax } from '../src/client/columns.ts'

describe('clampWidth', () => {
  it('clamps into the range and rounds', () => {
    expect(clampWidth(250.4, 240, 420)).toBe(250)
    expect(clampWidth(100, 240, 420)).toBe(240)
    expect(clampWidth(9999, 240, 420)).toBe(420)
  })
})

describe('defaultRightbarWidth & rightbarMax', () => {
  it('scales the rightbar ceiling dynamically with viewport above 1200px floor', () => {
    expect(rightbarMax(1440)).toBe(1200)
    expect(rightbarMax(1920)).toBe(1200)
    expect(rightbarMax(2560)).toBe(1536)
    expect(rightbarMax(3000)).toBe(1800)
  })

  it('defaults to 3/7 of the viewport clamped to [RIGHTBAR_MIN, rightbarMax]', () => {
    expect(defaultRightbarWidth(700)).toBe(320)
    expect(defaultRightbarWidth(1440)).toBe(617)
    expect(defaultRightbarWidth(1920)).toBe(823)
    expect(defaultRightbarWidth(3000)).toBe(1286)
  })
})

describe('computeColumns', () => {
  it('gives each edge column its preference when the center has enough room', () => {
    expect(computeColumns(1920, 280, 600)).toEqual({ sidebar: 280, center: 1032, rightbar: 600 })
  })

  it('keeps only the left rail when both panels are closed', () => {
    expect(computeColumns(1920, 0, 0)).toEqual({ sidebar: 56, center: 1864, rightbar: 0 })
  })

  it('clamps the sidebar to 248-420px and the right panel to 320px-rightbarMax(viewport)', () => {
    expect(computeColumns(3000, 9999, 9999)).toEqual({ sidebar: 420, center: 772, rightbar: 1800 })
    expect(computeColumns(1920, 1, 1)).toEqual({ sidebar: 248, center: 1344, rightbar: 320 })
  })

  it.each([
    [1300, 280, 624, 388],
    [1100, 280, 424, 388],
    [1136, 420, 320, 388],
    [1135, 420, 0, 715],
    [1024, 420, 0, 604],
    [772, 0, 320, 388],
    [771, 0, 0, 715],
    [455, 0, 0, 399],
    [20, 0, 0, 0],
  ])('solves frame %i and sidebar %i to right %i and center %i', (viewport, sidebar, rightbar, center) => {
    expect(computeColumns(viewport, sidebar, 720)).toEqual({ sidebar: sidebar || 56, center, rightbar })
  })

  it('reserves the leading inset beside a Session column without a left track', () => {
    expect(computeColumns(724, 0, 408, 0, 8)).toEqual({ sidebar: 0, center: 396, rightbar: 320 })
    expect(computeColumns(723, 0, 408, 0, 8).rightbar).toBe(0)
  })

  it('does not reduce the wide sidebar to keep the right panel open', () => {
    expect(computeColumns(1024, 420, 500)).toEqual({ sidebar: 420, center: 604, rightbar: 0 })
  })

  it('restores a still-open preference when the frame widens', () => {
    expect(computeColumns(1100, 280, 700).rightbar).toBe(424)
    expect(computeColumns(1920, 280, 700).rightbar).toBe(700)
  })

  it('leaves a closed right track closed when the frame widens', () => {
    expect(computeColumns(755, 0, 0).rightbar).toBe(0)
    expect(computeColumns(1920, 0, 0).rightbar).toBe(0)
  })
})
