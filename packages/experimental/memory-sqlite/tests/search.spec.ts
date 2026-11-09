/** Pure recall helpers. */
import { describe, expect, it } from 'vitest'
import { MemorySqliteError } from '../src/errors.ts'
import {
  RECALL_WEIGHTS, blendRelevance, decodeVector, encodeVector, entityKey, ftsQuery, recencyScore, similarity, unitVector,
  type RelevanceSignals,
} from '../src/search.ts'

describe('entityKey', () => {
  it('trims, lower-cases, and normalizes composed characters', () => {
    expect(entityKey('  Alice ')).toBe('alice')
    expect(entityKey('Café')).toBe(entityKey('Café'))
  })
})

describe('ftsQuery', () => {
  it('quotes each word of three or more characters and drops shorter ones', () => {
    expect(ftsQuery('Who is the CEO of Acme?')).toBe('"Who" OR "the" OR "CEO" OR "Acme"')
  })

  it('keeps query syntax inert', () => {
    expect(ftsQuery('foo" OR NOT bar*')).toBe('"foo" OR "NOT" OR "bar"')
  })

  it('splits CJK tokens into overlapping three-character windows', () => {
    expect(ftsQuery('发布计划')).toBe('"发布计" OR "布计划"')
    expect(ftsQuery('发布')).toBeUndefined()
  })

  it('removes duplicate terms and caps the expression', () => {
    expect(ftsQuery('alpha alpha')).toBe('"alpha"')
    const many = Array.from({ length: 100 }, (_, index) => `term${index}`).join(' ')
    expect(ftsQuery(many)?.split(' OR ')).toHaveLength(64)
  })

  it('returns nothing for text without a usable token', () => {
    expect(ftsQuery('')).toBeUndefined()
    expect(ftsQuery('a b ?!')).toBeUndefined()
  })
})

describe('recencyScore', () => {
  it('is 1 at the valid instant, halves each half-life, and never exceeds 1 for a future fact', () => {
    const day = 86_400_000
    expect(recencyScore(1000, 1000, 30)).toBe(1)
    expect(recencyScore(0, 30 * day, 30)).toBeCloseTo(0.5)
    expect(recencyScore(0, 60 * day, 30)).toBeCloseTo(0.25)
    expect(recencyScore(5 * day, 0, 30)).toBe(1)
  })
})

describe('blendRelevance', () => {
  const base: RelevanceSignals = { rank: 2, maxRank: 4, similarity: 0.5, recency: 1, entityHit: false, recallWeight: 1 }

  it('weights text, vector, and recency 0.6, 0.3, and 0.1', () => {
    expect(RECALL_WEIGHTS).toEqual({ text: 0.6, vector: 0.3, recency: 0.1 })
    expect(blendRelevance(base)).toBeCloseTo(0.6 * 0.5 + 0.3 * 0.5 + 0.1)
  })

  it('adds 1 for an exact entity match so it outranks any text-only match', () => {
    const best = blendRelevance({ ...base, rank: 4, similarity: 1 })
    expect(best).toBeCloseTo(1)
    expect(blendRelevance({ ...base, rank: 0, similarity: 0, recency: 0.01, entityHit: true })).toBeGreaterThan(best)
  })

  it('scales by the decay weight and tolerates an all-zero text rank', () => {
    expect(blendRelevance({ ...base, recallWeight: 0.5 })).toBeCloseTo(blendRelevance(base) / 2)
    expect(blendRelevance({ ...base, rank: 0, maxRank: 0, similarity: 0 })).toBeCloseTo(0.1)
  })
})

describe('vectors', () => {
  it('scales to unit length', () => {
    const vector = unitVector([3, 4], 2)
    expect(Array.from(vector)).toEqual([expect.closeTo(0.6), expect.closeTo(0.8)])
  })

  it.each([
    ['a wrong length', [1, 2, 3]],
    ['a non-finite entry', [1, Number.NaN]],
    ['a zero vector', [0, 0]],
  ])('rejects %s', (_label, values) => {
    expect(() => unitVector(values, 2)).toThrow(MemorySqliteError)
  })

  it('round-trips through the little-endian blob encoding', () => {
    const vector = unitVector([1, -2, 3], 3)
    const bytes = encodeVector(vector)
    expect(bytes).toHaveLength(12)
    expect(Array.from(decodeVector(bytes))).toEqual(Array.from(vector))
    expect(Array.from(decodeVector(bytes.subarray(4)))).toEqual(Array.from(vector.subarray(1)))
  })

  it('floors cosine similarity at 0 and caps it at 1', () => {
    const a = unitVector([1, 0], 2)
    expect(similarity(a, unitVector([1, 0], 2))).toBe(1)
    expect(similarity(a, unitVector([0, 1], 2))).toBe(0)
    expect(similarity(a, unitVector([-1, 0], 2))).toBe(0)
    expect(similarity(a, unitVector([1, 1], 2))).toBeCloseTo(Math.SQRT1_2)
  })
})
