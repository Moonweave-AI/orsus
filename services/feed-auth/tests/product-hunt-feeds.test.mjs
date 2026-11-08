import assert from 'node:assert/strict'
import test from 'node:test'
import { productHuntAccountName, readProductHuntFeed } from '../src/product-hunt-feeds.mjs'

const owner = { id: 'user-1', username: 'ada', isViewer: true }
const creator = { id: 'user-2', username: 'bob', name: 'Bob', isFollowing: true, url: 'https://www.producthunt.com/@bob' }
const topic = { id: 'tag-3', slug: 'tools', name: 'Tools', isFollowing: true, url: 'https://www.producthunt.com/topics/tools' }
const lastPage = { hasNextPage: false, endCursor: null }
const launch = {
  id: 'launch-4', name: 'Tool', createdAt: '2026-11-04T10:00:00.000Z', description: 'A real launch description.',
  url: 'https://www.producthunt.com/products/tool/launches/tool?utm_source=fixture',
}

function productHunt(respond) {
  const calls = []
  async function fetcher(url, request) {
    assert.equal(url.href, 'https://api.producthunt.com/v2/api/graphql')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.authorization, 'Bearer fixture-token')
    const body = JSON.parse(request.body)
    calls.push(body)
    return respond(body)
  }
  return { fetcher, calls }
}

test('verifies the authenticated viewer instead of accepting a public profile', async () => {
  const verified = productHunt(() => Response.json({ data: { viewer: { user: owner } } }))
  assert.equal(await productHuntAccountName('fixture-token', verified.fetcher), '@ada')
  assert.match(verified.calls[0].query, /viewer\s*\{\s*user\s*\{\s*id isViewer username/)
  const guest = productHunt(() => Response.json({ data: { viewer: { user: { ...owner, isViewer: false } } } }))
  await assert.rejects(productHuntAccountName('fixture-token', guest.fetcher), error => error.status === 403)
})

test('reads authenticated follows and deduplicates launches shared by a creator and topic', async () => {
  const { fetcher, calls } = productHunt(({ query, variables }) => {
    if (query.includes('FeedCreators')) {
      assert.match(query, /following\(first: 8, after: \$after\)/)
      return Response.json({ data: { viewer: { user: { ...owner, following: { pageInfo: lastPage, nodes: [
        { ...creator, madePosts: { nodes: [{ ...launch, makers: [{ id: creator.id }] }] } },
      ] } } } } })
    }
    if (query.includes('FeedTopics')) {
      assert.match(query, /followedByUserid: \$owner/)
      assert.deepEqual(variables, { owner: 'user-1', after: null })
      return Response.json({ data: { viewer: { user: owner }, topics: { pageInfo: lastPage, nodes: [topic] } } })
    }
    assert.match(query, /posts\(topic: \$t0, first: 14, order: NEWEST\)/)
    assert.deepEqual(variables, { t0: 'tools' })
    return Response.json({ data: { t0: { nodes: [{ ...launch, topics: { nodes: [{ id: topic.id }] } }] } } })
  })
  const result = await readProductHuntFeed('fixture-token', fetcher)
  assert.equal(calls.length, 3)
  assert.deepEqual(result, [
    { id: 'launch:launch-4', title: 'Tool', url: 'https://www.producthunt.com/products/tool/launches/tool',
      publishedAt: launch.createdAt, content: { format: 'text', text: launch.description },
      summary: 'Product Hunt · launch by followed creator @bob' },
  ])
})

test('rejects a mismatched maker, GraphQL partial errors, and provider throttling', async () => {
  const mismatched = productHunt(({ query }) => query.includes('FeedCreators')
    ? Response.json({ data: { viewer: { user: { ...owner, following: { pageInfo: lastPage, nodes: [
      { ...creator, madePosts: { nodes: [{ ...launch, makers: [{ id: 'elsewhere' }] }] } },
    ] } } } } }) : Response.json({ data: { topics: { nodes: [] } } }))
  await assert.rejects(readProductHuntFeed('fixture-token', mismatched.fetcher), error => error.status === 502)
  const partial = productHunt(() => Response.json({ data: { viewer: { user: owner } }, errors: [{ message: 'Limited grant' }] }))
  await assert.rejects(productHuntAccountName('fixture-token', partial.fetcher), error => error.status === 502)
  const throttled = productHunt(() => new Response('', { status: 429, headers: { 'retry-after': '60' } }))
  await assert.rejects(readProductHuntFeed('fixture-token', throttled.fetcher), error => error.status === 429 && error.headers.get('retry-after') === '60')
})

test('checks the viewer on later creator and topic pages and rejects a repeated cursor', async () => {
  const otherOwner = { ...owner, id: 'user-99' }
  const followingPage = { pageInfo: { hasNextPage: true, endCursor: 'more-creators' }, nodes: [
    { ...creator, madePosts: { nodes: [] } },
  ] }
  const switchCreatorViewer = productHunt(({ variables }) => Response.json({ data: { viewer: { user: {
    ...(variables.after ? otherOwner : owner), following: followingPage,
  } } } }))
  await assert.rejects(readProductHuntFeed('fixture-token', switchCreatorViewer.fetcher), error => error.status === 403)
  assert.deepEqual(switchCreatorViewer.calls.map(call => call.variables.after), [null, 'more-creators'])

  const pagedTopics = ({ query, variables }, switchViewer = false) => {
    if (query.includes('FeedCreators')) return Response.json({ data: { viewer: { user: {
      ...owner, following: { pageInfo: lastPage, nodes: [] },
    } } } })
    if (query.includes('FeedTopics')) return Response.json({ data: {
      viewer: { user: switchViewer && variables.after ? otherOwner : owner },
      topics: { pageInfo: { hasNextPage: true, endCursor: 'more-topics' },
        nodes: variables.after ? [{ ...topic, id: 'tag-5', slug: 'more-tools', url: 'https://www.producthunt.com/topics/more-tools' }] : [topic] },
    } })
    return Response.json({ data: { t0: { nodes: [] } } })
  }
  const switchTopicViewer = productHunt(request => pagedTopics(request, true))
  await assert.rejects(readProductHuntFeed('fixture-token', switchTopicViewer.fetcher), error => error.status === 403)
  const repeatedCursor = productHunt(pagedTopics)
  await assert.rejects(readProductHuntFeed('fixture-token', repeatedCursor.fetcher), error => error.status === 502)
  assert.deepEqual(repeatedCursor.calls.filter(call => call.query.includes('FeedTopics')).map(call => call.variables.after),
    [null, 'more-topics'])
})
