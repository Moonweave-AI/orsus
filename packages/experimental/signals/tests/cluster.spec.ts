import { describe, expect, it } from 'vitest'
import { entityOverlap, selectStory, spanFits, type ClusterConfig, type ClusterStory } from '../src/cluster.ts'

const config: ClusterConfig = { windowMs: 100, entityOverlapMin: 0.5, embeddingSimilarityMin: 0.5 }

function story(id: string, extra: Partial<ClusterStory> = {}): ClusterStory {
  return {
    id,
    firstSeen: 0,
    lastSeen: 0,
    anchorEntities: ['acme', 'beta', 'gamma'],
    embedding: [1, 0],
    ...extra,
  }
}

describe('story membership', () => {
  it('scores overlap and the time span', () => {
    expect(entityOverlap([], ['acme'])).toBe(0)
    expect(entityOverlap(['acme'], [])).toBe(0)
    expect(entityOverlap(['acme', 'acme'], ['acme'])).toBe(1)
    expect(entityOverlap(['acme', 'beta'], ['acme', 'other'])).toBe(0.5)
    expect(spanFits(0, 10, 100, 100)).toBe(true)
    expect(spanFits(0, 10, 101, 100)).toBe(false)
  })

  it('picks the highest overlap, then cosine, then the lowest id', () => {
    const signal = { publishedAt: 0, entities: ['acme', 'beta', 'gamma'], embedding: [1, 0] }
    expect(selectStory(signal, [], config)).toBeUndefined()
    expect(selectStory({ ...signal, publishedAt: 101 }, [story('a')], config)).toBeUndefined()
    expect(selectStory(
      { ...signal, entities: ['other'], embedding: [0, 1] },
      [story('a')],
      config,
    )).toBeUndefined()
    expect(selectStory(signal, [story('only')], config)?.id).toBe('only')
    const partial = story('partial', { anchorEntities: ['acme', 'beta', 'other'], embedding: [1, 0] })
    const full = story('full', { anchorEntities: ['acme', 'beta', 'gamma'], embedding: [1, 0] })
    expect(selectStory(signal, [partial, full], config)?.id).toBe('full')
    const far = story('far', { embedding: [1, 1] })
    const near = story('near', { embedding: [1, 0] })
    expect(selectStory(signal, [far, near], config)?.id).toBe('near')
    expect(selectStory(signal, [near, far], config)?.id).toBe('near')
    const later = story('b')
    const earlier = story('a')
    expect(selectStory(signal, [later, earlier], config)?.id).toBe('a')
  })
})
