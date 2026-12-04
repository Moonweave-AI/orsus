import { describe, expect, it } from 'vitest'
import { namesRefusedPerson } from '../src/index.ts'

describe('named-person refusal policy', () => {
  it('matches whole words case-insensitively', () => {
    expect(namesRefusedPerson('A portrait of ANN Lee at a cafe', ['ann lee'])).toBe(true)
    expect(namesRefusedPerson('The annex building', ['Ann'])).toBe(false)
    expect(namesRefusedPerson('Ann.', ['Ann'])).toBe(true)
  })

  it('normalizes width variants and whitespace', () => {
    expect(namesRefusedPerson('ＡＮＮ    Lee', ['ann lee'])).toBe(true)
  })

  it('matches names written without word separators as substrings', () => {
    expect(namesRefusedPerson('画一幅张三的肖像', ['张三'])).toBe(true)
    expect(namesRefusedPerson('画一幅李四的肖像', ['张三'])).toBe(false)
  })

  it('escapes pattern characters in a name', () => {
    expect(namesRefusedPerson('Dr. (Ann) [Lee]', ['(ann) [lee]'])).toBe(true)
    expect(namesRefusedPerson('anything', [])).toBe(false)
  })
})
