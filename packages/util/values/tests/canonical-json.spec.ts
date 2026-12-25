import { describe, expect, it } from 'vitest'
import { canonicalizeJson } from '../src/index.ts'

describe('canonicalizeJson', () => {
  it('sorts object keys and omits undefined fields at every depth', () => {
    expect(canonicalizeJson({ b: [1, { d: null, c: true }], a: 'x', skipped: undefined }))
      .toBe('{"a":"x","b":[1,{"c":true,"d":null}]}')
  })

  it('writes a Date as its ISO string and an undefined array item as null', () => {
    expect(canonicalizeJson([new Date(0), undefined])).toBe('["1970-01-01T00:00:00.000Z",null]')
  })

  it('refuses a value without a JSON form', () => {
    expect(() => canonicalizeJson({ run: () => 1 })).toThrow(TypeError)
  })
})
