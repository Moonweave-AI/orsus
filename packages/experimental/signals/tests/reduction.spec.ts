import { afterEach, describe, expect, it, vi } from 'vitest'
import { cosine, embed } from '../src/normalize.ts'
import { boot, contexts, feed, START } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

function phrasesApart(): { readonly acme: string; readonly beta: string } {
  const acme = 'acmeacme'
  const vector = embed(`${acme} ${acme}`, 64)
  for (let i = 0; i < 8000; i += 1) {
    const beta = `beta${i}`
    if (cosine(vector, embed(`${beta} ${beta}`, 64)) < 0.55) return { acme, beta }
  }
  throw new Error('no dissimilar pair')
}

describe('duplicate briefs', () => {
  it('reduces an 80-item duplicate cohort to 2 stories', async () => {
    const { acme, beta } = phrasesApart()
    const h = await boot()
    const start = START.getTime()
    for (let i = 0; i < 40; i += 1) {
      await h.signals.ingestFeed(feed(`acme-${i}`, {
        title: acme,
        summary: acme,
        entities: ['acme'],
        publishedAt: start + i * 1_000,
      }))
    }
    for (let i = 0; i < 40; i += 1) {
      await h.signals.ingestFeed(feed(`beta-${i}`, {
        title: beta,
        summary: beta,
        entities: ['beta'],
        publishedAt: start + i * 1_000,
      }))
    }
    const stories = h.signals.stories()
    expect(stories).toHaveLength(2)
    expect(stories.map(story => story.signals.length).sort((left, right) => left - right)).toEqual([40, 40])
    expect(h.signals.signals()).toHaveLength(80)
    expect(1 - stories.length / 80).toBeGreaterThanOrEqual(0.7)
  })
})
