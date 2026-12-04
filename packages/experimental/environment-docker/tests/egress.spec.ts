import { describe, expect, it } from 'vitest'
import { isEgressSeam } from '../src/index.ts'

describe('isEgressSeam', () => {
  it('recognizes an object with an attach method only', () => {
    expect(isEgressSeam({ attach: () => Promise.resolve() })).toBe(true)
    expect(isEgressSeam({ attach: 1 })).toBe(false)
    expect(isEgressSeam({})).toBe(false)
    expect(isEgressSeam(undefined)).toBe(false)
    expect(isEgressSeam('attach')).toBe(false)
  })
})
