/** CNN Popular retains current travel articles without accepting navigation or unranked content. */
import { expect, it } from 'vitest'
import { wave4D11PopularRoutes } from '../../src/platform-batches/wave4/d11-popular.ts'

it('keeps undated Travel articles in publisher popularity order with their native synopsis', async () => {
  const route = wave4D11PopularRoutes.find(value => value.sourceName === 'CNN' && value.flow === 'F4')
  if (!route?.read) throw new Error('Missing CNN Popular reader')
  const recommendations = [
    { content_type: 'NewsArticle', headline: 'Leading political story', description: 'Publisher lead summary',
      url: 'https://www.cnn.com/2026/11/06/politics/leading-story', _score: 1 },
    { content_type: 'NewsArticle', headline: 'A chance encounter on vacation', description: 'Publisher travel summary',
      url: 'https://www.cnn.com/travel/friendship-dates-mother-sofia-bulgaria-chance-encounters', _score: 0.25 },
  ]
  const response = (rows = recommendations) => Response.json({ tenant_id: 'popular.en', recommendations: rows })
  const rows = await route.read.collect(async () => response())
  expect(rows[1]).toEqual({ id: recommendations[1]?.url, url: recommendations[1]?.url,
    title: 'A chance encounter on vacation', summary: 'CNN Popular · #2\nPublisher travel summary' })
  for (const url of ['https://www.cnn.com/travel', 'https://www.cnn.com/about/some-page', 'https://other.example/travel/some-story']) {
    await expect(route.read.collect(async () => response([recommendations[0]!, { ...recommendations[1]!, url }])))
      .rejects.toThrow('Invalid CNN Popular article')
  }
})
