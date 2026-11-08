import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readGoogleBusiness } from '../src/google-business-feeds.mjs'

const status = expected => error => error instanceof Response && error.status === expected
const parent = 'accounts/123/locations/456'
const token = 'merchant-oauth-token'
const review = {
  name: `${parent}/reviews/review-1`, reviewId: 'review-1', comment: 'A helpful visit.',
  createTime: '2026-10-01T12:00:00Z', reviewer: { displayName: 'Person' },
  reviewReply: { comment: 'Thank you for visiting.', updateTime: '2026-10-03T12:00:00Z' },
}
const post = {
  name: `${parent}/localPosts/post-1`, state: 'LIVE', summary: 'Opening on Saturday',
  createTime: '2026-10-02T12:00:00Z', searchUrl: 'https://local.google.com/place?post=1',
}

test('Google Business F3 scopes reviews to the authorized location and retains an exact business reply', async () => {
  const items = await readGoogleBusiness('F3', parent, token, async (address, request) => {
    assert.equal(address, `https://mybusiness.googleapis.com/v4/${parent}/reviews?pageSize=20&orderBy=updateTime+desc`)
    assert.equal(request.headers.authorization, `Bearer ${token}`)
    assert.equal(request.method, 'GET')
    assert.equal(request.redirect, 'error')
    return Response.json({ reviews: [review] })
  })
  assert.deepEqual(items, [{
    id: 'review-1', title: 'A helpful visit.', publishedAt: '2026-10-03T12:00:00.000Z',
    summary: 'A helpful visit.\n\nBusiness reply: Thank you for visiting.',
  }])
})

test('Google Business F5 includes published local posts and filters drafts or scheduled posts', async () => {
  const items = await readGoogleBusiness('F5', parent, token, async address => {
    assert.equal(address, `https://mybusiness.googleapis.com/v4/${parent}/localPosts?pageSize=20`)
    return Response.json({ localPosts: [post, { ...post, name: `${parent}/localPosts/post-2`, state: 'SCHEDULED' }] })
  })
  assert.deepEqual(items, [{
    id: 'post-1', title: 'Opening on Saturday', publishedAt: '2026-10-02T12:00:00.000Z',
    summary: 'Opening on Saturday', url: post.searchUrl,
  }])
})

test('Google Business rejects mismatched locations and preserves upstream permission denial', async () => {
  await assert.rejects(readGoogleBusiness('F3', parent, token, async () => Response.json({
    reviews: [{ ...review, name: 'accounts/123/locations/999/reviews/review-1' }],
  })), status(502))
  await assert.rejects(readGoogleBusiness('F5', parent, token, async () => new Response(null, { status: 403 })), status(403))
  await assert.rejects(readGoogleBusiness('F5', '../locations/456', token, async () => assert.fail('unexpected call')), status(400))
})
