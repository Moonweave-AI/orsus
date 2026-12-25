import { describe, expect, it } from 'vitest'
import { jsonValueSchema } from '../src/index.ts'

describe('jsonValueSchema', () => {
  it('accepts JSON of any depth', () => {
    const value = { name: 'a', on: true, none: null, list: [1, ['b', { deep: false }]] }
    expect(jsonValueSchema.parse(value)).toEqual(value)
  })

  it('rejects values JSON cannot hold', () => {
    for (const value of [undefined, Number.NaN, Number.POSITIVE_INFINITY, () => 1, { nested: [undefined] }]) {
      expect(jsonValueSchema.safeParse(value).success).toBe(false)
    }
  })
})
