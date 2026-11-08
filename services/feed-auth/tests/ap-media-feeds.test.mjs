import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readApByline } from '../src/ap-media-feeds.mjs'

const status = expected => error => error instanceof Response && error.status === expected
const item = {
  altids: { itemid: '1234567890abcdef1234567890abcdef' },
  type: 'text',
  pubstatus: 'usable',
  signals: ['newscontent'],
  bylines: [{ by: 'By JOSH BOAK and MARINA VILLENEUVE' }],
  headline: 'Published AP headline',
  versioncreated: '2025-04-01T12:34:00Z',
}

function response(query, items) {
  return Response.json({ data: { query, current_item_count: items.length, items: items.map(row => ({ item: row })) } })
}

test('AP requests recent first-party licensed text headlines for the exact selected byline', async () => {
  const rows = await readApByline('Josh Boak', 'licensed-ap-key', async (address, request) => {
    const url = new URL(address)
    assert.equal(url.origin + url.pathname, 'https://api.ap.org/media/v2.2/content/search')
    assert.equal(request.method, 'GET')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers['x-api-key'], 'licensed-ap-key')
    const query = 'byline:"Josh Boak" AND source:ap AND type:text'
    assert.equal(url.searchParams.get('q'), query)
    assert.equal(url.searchParams.get('sort'), 'versioncreated:desc')
    assert.equal(url.searchParams.get('in_my_plan'), 'true')
    assert.equal(url.searchParams.get('page_size'), '20')
    return response(query, [item])
  })
  assert.deepEqual(rows, [{
    id: item.altids.itemid,
    title: item.headline,
    summary: 'Associated Press · Josh Boak',
    publishedAt: '2025-04-01T12:34:00.000Z',
  }])
})

test('AP suppresses nonmatching bylines and rows that require editorial or rights review', async () => {
  for (const changes of [
    { bylines: [{ by: 'By JOSH BOAKMAN' }] },
    { signals: ['test'] },
    { pubstatus: 'withheld' },
    { editorialtypes: ['Kill'] },
    { ednote: 'No Archiving Permitted' },
    { usageterms: ['AP Clients Only'] },
    { embargoed: '9999-01-01' },
    { expires: '2000-01-01' },
  ]) {
    const result = await readApByline('Josh Boak', 'licensed-ap-key', async url => {
      const query = new URL(url).searchParams.get('q')
      return response(query, [{ ...item, ...changes }, item])
    })
    assert.deepEqual(result, [])
  }
})

test('AP rejects a query injection, an unlicensed caller and a mismatched reply', async () => {
  const unused = async () => assert.fail('unexpected upstream request')
  await assert.rejects(readApByline('Josh" OR *', 'licensed-ap-key', unused), status(400))
  await assert.rejects(readApByline('Josh Boak', '', unused), status(503))
  await assert.rejects(readApByline('Josh Boak', 'licensed-ap-key', async () => response('different', [item])), status(502))
  await assert.rejects(readApByline('Josh Boak', 'licensed-ap-key', async () => new Response(null, { status: 403 })), status(403))
})
