/** Small pure helpers of the Docs page: people, relative times, the no-change handler, the tree walk, and the Host entry. */
import { describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import { unchanged } from '../src/client/DocPage.tsx'
import { ago, personOf } from '../src/client/people.ts'
import { descendantsOf } from '../src/client/tree.ts'
import { doc } from './store.support.client.ts'

describe('people', () => {
  it('names an unknown id by kind and words a recent time in seconds', () => {
    expect(personOf([], 'agent-x')).toMatchObject({ kind: 'agent', name: 'agent-x', self: false })
    expect(personOf([], 'u1').kind).toBe('human')
    expect(ago('en', 1_000, 1_000)).toBe('now')
    expect(ago('en', 0, 120_000)).toBe('2 minutes ago')
  })
})

describe('helpers', () => {
  it('accepts no change, lists descendants, and has no Host behavior', () => {
    unchanged()
    expect(descendantsOf([doc('a'), doc('b', { parent: 'a' }), doc('c', { parent: 'b' }), doc('d', { parent: 'a', trashed: true })], 'a')).toEqual(['b', 'c'])
    apply()
  })
})
