import { Context } from '@moonweaveai/cordis'
import { describe, expect, it } from 'vitest'
import { readRegisteredSpaces } from '../src/registered-spaces.ts'

const withRegistry = (registry: unknown): Context => {
  const ctx = new Context()
  ctx.provide('spaceRegistry' as never, registry as never)
  return ctx
}

describe('readRegisteredSpaces', () => {
  it('returns the registry Spaces in its order, archived ones included', () => {
    const spaces = [{ id: 'b', archived: true }, { id: 'a' }]
    expect(readRegisteredSpaces(withRegistry({ listSpaces: () => spaces }))).toEqual(spaces)
  })

  it('returns undefined without a registry that lists Spaces', () => {
    expect(readRegisteredSpaces(new Context())).toBeUndefined()
    expect(readRegisteredSpaces(withRegistry({}))).toBeUndefined()
  })
})
