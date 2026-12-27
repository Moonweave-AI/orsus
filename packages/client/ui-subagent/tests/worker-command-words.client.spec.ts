import { describe, expect, it } from 'vitest'
import { commandWords } from '../src/client/workers/command-words.ts'

describe('a typed worker command', () => {
  it('keeps quoted paths with spaces and Windows backslashes together', () => {
    expect(commandWords(String.raw`"C:\Program Files\x\agent.exe" --name="a b" 'c d'`))
      .toEqual([String.raw`C:\Program Files\x\agent.exe`, '--name=a b', 'c d'])
    expect(commandWords('  ')).toEqual([])
  })
})
