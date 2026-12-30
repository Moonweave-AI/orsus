/** Thrown values become errors, and parent chains are searched without looping. */
import { describe, expect, it } from 'vitest'
import { asError, hasAncestor } from '../src/index.ts'

describe('asError', () => {
  it('keeps an error and wraps every other value', () => {
    const error = new TypeError('kept')
    expect(asError(error, 'fallback')).toBe(error)
    expect(asError('text', 'fallback')).toMatchObject({ message: 'text', cause: 'text' })
    expect(asError(7, 'fallback')).toMatchObject({ message: '7', cause: 7 })
    expect(asError(false, 'fallback')).toMatchObject({ message: 'false', cause: false })
    expect(asError(9n, 'fallback')).toMatchObject({ message: '9', cause: 9n })
    expect(asError({ code: 1 }, 'fallback')).toMatchObject({ message: 'fallback', cause: { code: 1 } })
    const missing = asError(undefined, 'fallback')
    expect(missing.message).toBe('fallback')
    expect('cause' in missing).toBe(false)
  })
})

describe('hasAncestor', () => {
  const parents = new Map([['child', 'middle'], ['middle', 'root'], ['left', 'right'], ['right', 'left']])
  const parentOf = (member: string): string | undefined => parents.get(member)

  it('finds a direct and a distant ancestor, but not the member itself or a descendant', () => {
    expect(hasAncestor('child', 'middle', parentOf)).toBe(true)
    expect(hasAncestor('child', 'root', parentOf)).toBe(true)
    expect(hasAncestor('child', 'child', parentOf)).toBe(false)
    expect(hasAncestor('root', 'child', parentOf)).toBe(false)
  })

  it('ends in a circular chain', () => {
    expect(hasAncestor('left', 'root', parentOf)).toBe(false)
  })
})
