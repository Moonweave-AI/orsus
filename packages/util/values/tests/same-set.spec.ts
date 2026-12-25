import { describe, expect, it } from 'vitest'
import { sameSet } from '../src/index.ts'

describe('sameSet', () => {
  it('compares membership regardless of insertion order', () => {
    expect(sameSet(new Set([1, 2]), new Set([2, 1]))).toBe(true)
    expect(sameSet(new Set([1, 2]), new Set([1, 3]))).toBe(false)
    expect(sameSet(new Set([1]), new Set([1, 2]))).toBe(false)
  })
})
