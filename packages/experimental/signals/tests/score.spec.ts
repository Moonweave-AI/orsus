import { describe, expect, it } from 'vitest'
import { cosine, embed } from '../src/normalize.ts'
import { computeScore, matchingDescriptions, storyCredibility, storyNovelty } from '../src/score.ts'
import { StoryId } from '../src/types.ts'

function textWithCosine(base: string, dimensions: number, accept: (value: number) => boolean): string {
  const vector = embed(base, dimensions)
  for (let i = 0; i < 8000; i += 1) {
    const text = `probe${i} extra`
    if (accept(cosine(vector, embed(text, dimensions)))) return text
  }
  throw new Error('no probe text matched')
}

describe('story score', () => {
  it('uses the primary source weight', () => {
    expect(storyCredibility([], () => 1)).toEqual({ value: 0, source: '' })
    const higherLater = storyCredibility(['a', 'b'], source => (source === 'b' ? 0.9 : 0.2))
    expect(higherLater).toEqual({ value: 0.2, source: 'a' })
    const higherFirst = storyCredibility(['a', 'b'], source => (source === 'a' ? 0.9 : 0.2))
    expect(higherFirst).toEqual({ value: 0.9, source: 'a' })
  })

  it('ignores itself and neighbors outside the novelty window', () => {
    const self = StoryId('self')
    const novelty = storyNovelty([1, 0], self, [
      { id: self, embedding: [1, 0], lastSeen: 0 },
      { id: StoryId('old'), embedding: [1, 0], lastSeen: 100 },
      { id: StoryId('near'), embedding: [1, 1], lastSeen: 5 },
    ], 0, 10)
    expect(novelty).toBeCloseTo(1 - Math.SQRT1_2)
    expect(storyNovelty([1, 0], self, [], 0, 10)).toBe(1)
  })

  it('keeps tied winners and every description above the floor', () => {
    const dimensions = 16
    const base = 'acmeacme'
    const mid = textWithCosine(base, dimensions, value => value >= 0.3 && value < 0.99)
    const low = textWithCosine(base, dimensions, value => value === 0)
    const matched = matchingDescriptions(embed(base, dimensions), [
      { id: 'mid', text: mid },
      { id: 'best', text: base },
      { id: 'tie', text: base },
      { id: 'low', text: low },
    ], dimensions, 0.3)
    expect(matched.cosine).toBe(1)
    expect(matched.ids).toEqual(['best', 'tie', 'mid'])
  })

  it('multiplies cosine, credibility, and novelty', () => {
    const score = computeScore({
      embedding: [1, 0],
      sources: ['feed:alpha', 'feed:beta'],
      selfId: StoryId('story-1'),
      neighbors: [{ id: StoryId('story-2'), embedding: [1, 0], lastSeen: 0 }],
      descriptions: [],
      now: 5,
      noveltyWindowMs: 10,
      dimensions: 2,
      similarityMin: 0.5,
      credibilityOf: source => (source === 'feed:beta' ? 0.9 : 0.2),
    })
    expect(score.cosine).toBe(0)
    expect(score.credibility).toBe(0.2)
    expect(score.credibilitySource).toBe('feed:alpha')
    expect(score.novelty).toBe(0)
    expect(score.relevance).toBe(0)
    expect(score.matchedDescriptionIds).toEqual([])
    expect(score.scoredAt).toBe(5)
  })
})
