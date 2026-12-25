import { describe, expect, it } from 'vitest'
import { nonBlankStringFields } from '../src/index.ts'

describe('nonBlankStringFields', () => {
  it('returns the trimmed strings in key order and leaves out absent, blank, and other values', () => {
    const input = { cmd: ' ls ', command: 'git push', script: '  ', code: 5 }
    expect(nonBlankStringFields(input, ['command', 'cmd', 'script', 'code', 'absent'])).toEqual(['git push', 'ls'])
  })

  it('reads nothing from values that are not plain objects', () => {
    for (const value of [null, undefined, 'text', 3, ['command']]) expect(nonBlankStringFields(value, ['command', '0'])).toEqual([])
  })
})
