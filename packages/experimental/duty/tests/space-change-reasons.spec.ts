import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SPACE_CHANGE_REASONS } from '../src/sources/space-event.ts'

const spaceSource = fileURLToPath(new URL('../../../workspace/space/src/', import.meta.url))
const literal = /'([a-z]+(?:-[a-z]+)*)'/g

/** Text of the balanced argument list that opens at `open`. */
function argumentText(source: string, open: number): string {
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '(') depth += 1
    if (source[index] === ')') depth -= 1
    if (depth === 0) return source.slice(open + 1, index)
  }
  throw new Error('unbalanced call in Space source')
}

/** Reason literals that reach `space/changed` through `changed(spaceId, reason)` calls and direct emits. */
function emittedReasons(): Set<string> {
  const found = new Set<string>()
  for (const name of readdirSync(spaceSource).filter(file => file.endsWith('.ts'))) {
    const source = readFileSync(`${spaceSource}${name}`, 'utf8')
    for (const call of source.matchAll(/\bchanged\(/g)) {
      const args = argumentText(source, call.index + call[0].length - 1)
      const comma = args.indexOf(',')
      if (comma < 0) continue
      const reason = args.slice(comma + 1)
      for (const [, value] of reason.matchAll(literal)) found.add(value as string)
      const variable = /^\s*([a-zA-Z]+)\s*$/.exec(reason)?.[1]
      if (variable === undefined) continue
      for (const assignment of source.matchAll(new RegExp(`const ${variable} = ([^\\n]+)`, 'g'))) {
        for (const [, value] of (assignment[1] ?? '').replace(/===\s*'[^']*'/g, '').matchAll(literal)) found.add(value as string)
      }
      // A helper method can take the reason as a parameter typed as a union of literals.
      for (const parameter of source.matchAll(new RegExp(`\\b${variable}: ((?:'[a-z-]+'(?: \\| )?)+)`, 'g'))) {
        for (const [, value] of (parameter[1] ?? '').matchAll(literal)) found.add(value as string)
      }
    }
    for (const [, value] of source.matchAll(/emit\('space\/changed', \{[^}]*reason: '([a-z-]+)'/g)) found.add(value as string)
  }
  return found
}

describe('SPACE_CHANGE_REASONS', () => {
  it('lists exactly the reasons the Space ledger emits', () => {
    const emitted = [...emittedReasons()].sort()
    expect(emitted.length).toBeGreaterThan(50)
    expect([...SPACE_CHANGE_REASONS].sort()).toEqual(emitted)
  })
})
