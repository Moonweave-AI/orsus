import { describe, expect, it } from 'vitest'
import { matchesEntityQuery } from '../src/index.ts'

describe('matchesEntityQuery', () => {
  it('finds the trimmed query in any field, ignoring letter case', () => {
    expect(matchesEntityQuery(' LAUNCH ', [undefined, 'Q4 launch plan'])).toBe(true)
    expect(matchesEntityQuery('budget', [undefined, 'Q4 launch plan'])).toBe(false)
  })

  it('matches every entity while the query is blank', () => {
    expect(matchesEntityQuery('  ', [])).toBe(true)
  })
})
