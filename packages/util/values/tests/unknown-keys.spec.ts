import { describe, expect, it } from 'vitest'
import { unknownKeys } from '../src/index.ts'

describe('unknownKeys', () => {
  it('lists the keys outside the allowed names in object order', () => {
    expect(unknownKeys({ b: 1, a: 2, c: 3, d: 4 }, ['a', 'c'])).toEqual(['b', 'd'])
    expect(unknownKeys({ a: 1 }, ['a'])).toEqual([])
  })

  it('reports nothing for values that are not plain objects', () => {
    expect(unknownKeys(null, [])).toEqual([])
    expect(unknownKeys(['x'], [])).toEqual([])
    expect(unknownKeys('text', [])).toEqual([])
    expect(unknownKeys(undefined, [])).toEqual([])
  })
})
