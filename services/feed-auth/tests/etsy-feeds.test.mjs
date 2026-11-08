import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readEtsyShop } from '../src/etsy-feeds.mjs'

const env = { FEED_ETSY_KEYSTRING: 'etsy-app-key', FEED_ETSY_SHARED_SECRET: 'etsy-app-secret' }
const status = expected => error => error instanceof Response && error.status === expected
const listing = {
  listing_id: 234,
  shop_id: 123,
  state: 'active',
  title: 'Wheel-thrown bowl',
  description: 'Handmade ceramic bowl.',
  url: 'https://www.etsy.com/listing/234/ceramic-bowl?ref=unnecessary',
  original_creation_timestamp: 1_700_000_000,
}

test('Etsy reads active listings from only the selected shop with the app header', async () => {
  const result = await readEtsyShop('123', env, async (url, request) => {
    assert.equal(url, 'https://openapi.etsy.com/v3/application/shops/123/listings/active?limit=20')
    assert.deepEqual(request, { method: 'GET', redirect: 'error', headers: {
      accept: 'application/json', 'x-api-key': 'etsy-app-key:etsy-app-secret',
    } })
    return Response.json({ count: 1, results: [listing] })
  })
  assert.deepEqual(result, [{
    id: '234',
    title: 'Wheel-thrown bowl',
    url: 'https://www.etsy.com/listing/234/ceramic-bowl',
    publishedAt: '2023-11-14T22:13:20.000Z',
    summary: 'Handmade ceramic bowl.',
  }])
})

test('Etsy keeps legitimate empty shops and rejects misplaced or inactive listings', async () => {
  assert.deepEqual(await readEtsyShop('123', env, async () => Response.json({ count: 0, results: [] })), [])
  for (const invalid of [
    { shop_id: 456 }, { state: 'draft' }, { url: 'https://example.org/listing/234/' },
    { url: 'https://www.etsy.com/listing/456/other' }, { listing_id: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    await assert.rejects(readEtsyShop('123', env, async () => Response.json({
      count: 1, results: [{ ...listing, ...invalid }],
    })), status(502))
  }
})

test('Etsy rejects missing publisher setup, invalid selectors and denied app reads', async () => {
  const unused = async () => assert.fail('unexpected upstream request')
  await assert.rejects(readEtsyShop('https://example.org', env, unused), status(400))
  await assert.rejects(readEtsyShop('9999999999999999', env, unused), status(400))
  await assert.rejects(readEtsyShop('123', {}, unused), status(503))
  await assert.rejects(readEtsyShop('123', env, async () => new Response(null, { status: 403 })), status(403))
})
