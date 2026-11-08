import assert from 'node:assert/strict'
import test from 'node:test'
import { readTumblrFeed } from '../src/tumblr-feeds.mjs'

test('reads the connected Tumblr account likes in native order without losing 64-bit IDs', async () => {
  const result = await readTumblrFeed('F6', { authorization: 'Bearer basic-scope-token' }, async (target, options) => {
    assert.equal(target, 'https://api.tumblr.com/v2/user/likes?limit=20')
    assert.equal(options.headers.authorization, 'Bearer basic-scope-token')
    return Response.json({ response: { liked_posts: [
      { id_string: '9007199254740993', title: 'Liked post', body: '<p>Body</p>', post_url: 'https://example.tumblr.com/post/9007199254740993', timestamp: 1_750_000_000 },
      { id_string: '9007199254740994', summary: 'Second' },
    ], liked_count: 22 } })
  })
  assert.deepEqual(result.map(value => value.id), ['9007199254740993', '9007199254740994'])
  assert.deepEqual(result[0].content, { text: '<p>Body</p>', format: 'html' })
  await assert.rejects(readTumblrFeed('F6', {}, async () => Response.json({ response: { posts: [] } })),
    error => error.status === 502)
})
