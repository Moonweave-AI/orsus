import { describe, expect, it } from 'vitest'
import { figureValue } from '../src/markdown/figure-value.ts'

describe('figureValue', () => {
  it('reads currencies, signs, grouping, and units as one comparable number', () => {
    expect(['$850K', '$1.2M', '€3bn', '48,210', '+12%', '−3 %', '-$5', '$-5', '.5'].map(figureValue))
      .toEqual([850_000, 1_200_000, 3e9, 48_210, 12, -3, -5, -5, 0.5])
    expect(['512 B', '2 KB', '1.5 GB'].map(figureValue)).toEqual([512, 2000, 1.5e9])
    expect(['850ms', '1.2 s', '3 min'].map(figureValue)).toEqual([0.85, 1.2, 180])
  })

  it('leaves other text alone', () => {
    expect(['', '—', '12 pcs', '2026-12-25', 'v1.2', '$', '1.2.3'].map(figureValue)).toEqual(Array(7).fill(undefined))
  })
})
