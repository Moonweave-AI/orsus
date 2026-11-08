import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readTrustpilotReviewDeletions, readTrustpilotReviews } from '../src/trustpilot-feeds.mjs'

const status = expected => error => error instanceof Response && error.status === expected
const key = 'authorized-trustpilot-key'
const unitId = '507f191e810c19729de860ea'
const review = {
  id: '607f191e810c19729de860eb', businessUnit: { id: unitId }, stars: 5,
  title: 'Quick delivery', text: 'My order arrived on time.', createdAt: '2025-02-01T00:00:00Z',
  companyReply: { text: 'Thank you.', createdAt: '2025-02-03T00:00:00Z' },
  consumer: { id: '617f191e810c19729de860eb', displayName: 'Reviewer' },
}

test('Trustpilot reads selected public review threads with business replies and no reviewer account data', async () => {
  const items = await readTrustpilotReviews(unitId, key, async (address, request) => {
    assert.equal(address, `https://api.trustpilot.com/v1/business-units/${unitId}/reviews?page=1&perPage=20&orderBy=createdat.desc&includeReportedReviews=false`)
    assert.equal(request.headers.apikey, key)
    assert.equal(request.redirect, 'error')
    return Response.json({ reviews: [review, { ...review, id: '707f191e810c19729de860eb', reportData: { reviewVisibility: 'hidden' } }] })
  })
  assert.deepEqual(items, [{
    id: review.id, title: review.title, url: `https://www.trustpilot.com/reviews/${review.id}`,
    publishedAt: '2025-02-03T00:00:00.000Z', summary: '5/5 · My order arrived on time.\n\nBusiness reply: Thank you.',
  }])
})

test('Trustpilot refuses cross-unit responses, invalid selectors and absent app configuration', async () => {
  await assert.rejects(readTrustpilotReviews('../private', key, async () => assert.fail('unexpected request')), status(400))
  await assert.rejects(readTrustpilotReviews(unitId, '', async () => assert.fail('unexpected request')), status(503))
  await assert.rejects(readTrustpilotReviews(unitId, key, async () => Response.json({
    reviews: [{ ...review, businessUnit: { id: '707f191e810c19729de860ea' } }],
  })), status(502))
})

test('Trustpilot returns deletion IDs and a bounded provider cursor', async () => {
  const selection = { startDate: '2025-02-01', endDate: '2025-02-28', nextToken: 'page-one==' }
  const items = await readTrustpilotReviewDeletions(selection, key, async address => {
    const url = new URL(address)
    assert.equal(url.pathname, '/v1/reviews/deletions')
    assert.deepEqual(Object.fromEntries(url.searchParams), { ...selection, limit: '100' })
    return Response.json({ reviews: [{ reviewId: review.id }], nextToken: 'page-two==' })
  })
  assert.deepEqual(items, { ids: [review.id], nextToken: 'page-two==' })
  await assert.rejects(readTrustpilotReviewDeletions(selection, key,
    async () => Response.json({ reviews: [], nextToken: selection.nextToken })), status(502))
})
