/** Nextdoor resource authorization, read-only OAuth, and provider-order projection. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  exchangeNextdoorConsent, nextdoorDisplaySelection, nextdoorOwnSelection, readNextdoorDisplay,
  readNextdoorOwnPosts, refreshNextdoorGrant, startNextdoorConsent,
} from '../src/nextdoor-feeds.mjs'
import { publisherSelection, readPublisherSelection } from '../src/publisher-feeds.mjs'

const DISPLAY = {
  FEED_NEXTDOOR_DISPLAY_APPROVED: 'true',
  FEED_NEXTDOOR_DISPLAY_CLIENT_ID: 'display-app',
  FEED_NEXTDOOR_DISPLAY_CLIENT_SECRET: 'display-secret',
}
const PUBLISH = {
  FEED_NEXTDOOR_PUBLISH_APPROVED: 'true',
  FEED_NEXTDOOR_PUBLISH_CLIENT_ID: 'publish-app',
  FEED_NEXTDOOR_PUBLISH_CLIENT_SECRET: 'publish-secret',
}
const TOPIC = 'topic:37.453,-122.181,5|road closures & weather'
const CITY = 'popular_city_post_v1__Buffalo_SC_US'
const AGENCY = '652558'
const CALLBACK = 'https://auth.moonweaveai.org/oauth/feeds/callback'
const STATE = 'nextdoor.' + 'X'.repeat(43)
const CODE = 'single-use-code'
const ACTOR = 'neighbor-verified'
const AUTHORIZED = { id: ACTOR, status: 'Activated', verified: true, is_neighbor_profile: true }
const SESSION = { kind: 'session', token: 'user-bearer', account: ACTOR, expiresAt: Date.now() + 60_000 }
const POST = { title: 'Community update', body: 'Nextdoor post body.', creation_date_epoch_seconds: Date.now() / 1000 - 60.5 }

function post(id, fields = {}) {
  return { ...POST, id, url: `https://nextdoor.com/p/${id}?utm_source=partner`, ...fields }
}

function status(code) {
  return error => error instanceof Response && error.status === code
}

function token(token = 'display-bearer') {
  return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 600 })
}

function displayFetch(scope, read) {
  return (input, init) => {
    const url = new URL(input)
    if (url.href === 'https://auth.nextdoor.com/v2/token') {
      assert.equal(init.method, 'POST')
      assert.equal(init.headers.authorization, 'Basic ' + btoa('display-app:display-secret'))
      assert.deepEqual(Object.fromEntries(init.body), { grant_type: 'client_credentials', scope })
      return token()
    }
    assert.equal(url.origin, 'https://nextdoor.com')
    assert.equal(init.headers.authorization, 'Bearer display-bearer')
    assert.equal(init.method, undefined)
    return read(url)
  }
}

test('the publisher seat and explicit F3 scope select only Nextdoor public geographic topic posts', async () => {
  const proof = 'P'.repeat(43)
  const digest = createHash('sha256').update(proof).digest('base64url')
  const env = { ...DISPLAY, FEED_PUBLISHER_SEATS: JSON.stringify({
    [digest]: { nextdoorDisplayLicense: true, expiresAt: Date.now() + 60_000 },
  }) }
  const request = new Request('https://auth.moonweaveai.org/oauth/feeds/publisher', { headers: { authorization: `Bearer ${proof}` } })
  const fields = { source: 'nextdoor', flow: 'F3', resource: TOPIC }
  const selection = await publisherSelection(request, fields, env)
  const values = new Map()
  const storage = { get: async key => values.get(key), put: async (key, value) => values.set(key, value) }
  const fetcher = displayFetch('openid content_api.search_post', url => {
    assert.equal(url.pathname, '/content_api/v2/search_post')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      lat: '37.453', lon: '-122.181', radius: '5', query: 'road closures & weather', include_comments: 'false',
    })
    return Response.json({ posts: [post('topic-1', {
      public_post_url: 'https://nextdoor.com/p/topic-1?utm_source=partner',
      url: 'https://nextdoor.com/choose_address/?next_url=/p/topic-1',
      comments: [{ body: 'Other person' }],
    })], posts_length: 1 })
  })
  assert.deepEqual(await readPublisherSelection(selection, storage, env, fetcher), [{
    id: 'topic-1', title: POST.title, url: 'https://nextdoor.com/p/topic-1?utm_source=partner',
    publishedAt: new Date(POST.creation_date_epoch_seconds * 1000).toISOString(), summary: POST.body,
  }])
  await assert.rejects(readPublisherSelection(selection, storage, env, fetcher), status(429))
  await assert.rejects(publisherSelection(request, { ...fields, flow: 'F4' }, env), status(400))
  await assert.rejects(publisherSelection(request, { ...fields, flow: 'F1' }, env), status(400))
  await assert.rejects(publisherSelection(request, { ...fields, flow: 'F2' }, env), status(400))
  await assert.rejects(publisherSelection(request, { ...fields, flow: 'F5', resource: 'self' }, env), status(400))
  await assert.rejects(publisherSelection(request, fields, { ...env, FEED_NEXTDOOR_DISPLAY_APPROVED: 'false' }), status(503))
  await assert.rejects(publisherSelection(new Request(request.url), fields, env), status(403))
  await assert.rejects(publisherSelection(request, fields, { ...env, FEED_PUBLISHER_SEATS: '{}' }), status(403))
})

test('topic search rejects invalid coordinates, an out-of-window result, and cross-site post URLs', async () => {
  for (const invalid of ['topic:90.1,0,5|a', 'topic:0,-181,5|a', 'topic:0,0,0|a', 'topic:0,0,5| ', 'topic:0,0,5|a|b',
    'https://nextdoor.com/group/somewhere', 'topic:0,0,5|a\nb']) {
    assert.equal(nextdoorDisplaySelection(invalid, DISPLAY), undefined)
  }
  const selected = nextdoorDisplaySelection(TOPIC, DISPLAY)
  for (const invalid of [post('old', { creation_date_epoch_seconds: POST.creation_date_epoch_seconds - 8 * 86400 }),
    post('unexpected', { url: 'https://nextdoor.com.evil.test/p/unexpected' }), post('wrong', { url: 'https://nextdoor.com/p/other' })]) {
    await assert.rejects(readNextdoorDisplay(selected, DISPLAY, displayFetch('openid content_api.search_post',
      () => Response.json({ posts: [invalid] }))), status(502))
  }
  await assert.rejects(readNextdoorDisplay(selected, DISPLAY, displayFetch('openid content_api.search_post',
    () => new Response(null, { status: 429, headers: { 'retry-after': '12' } }))),
  error => status(429)(error) && error.headers.get('retry-after') === '12')
})

test('city digest verifies the listed city and preserves the provider ranking up to 100 posts', async () => {
  const city = { id: CITY, city: 'Buffalo', state: 'SC', country: 'US' }
  const rows = Array.from({ length: 101 }, (_, index) => post(`rank-${101 - index}`, { score: index }))
  const selected = nextdoorDisplaySelection(`city:${CITY}`, DISPLAY)
  const display = fetch => readNextdoorDisplay(selected, DISPLAY, displayFetch('openid partner_api', fetch))
  const items = await display(url => {
    if (url.pathname === '/partner_api/v1/city_list') return Response.json([city])
    assert.equal(url.pathname, `/partner_api/v1/city_digest/${CITY}`)
    return Response.json({ city: city.city, state: city.state, country: city.country, posts: rows })
  })
  assert.deepEqual(items.map(item => item.id), rows.slice(0, 100).map(row => row.id))
  const byName = nextdoorDisplaySelection('city:buffalo, sc, us', DISPLAY)
  const fromName = await readNextdoorDisplay(byName, DISPLAY, displayFetch('openid partner_api', url =>
    url.pathname.endsWith('city_list') ? Response.json([city])
      : Response.json({ city: city.city, state: city.state, country: city.country, posts: rows.slice(0, 1) })))
  assert.equal(fromName[0].id, rows[0].id)
  await assert.rejects(display(url => {
    assert.equal(url.pathname, '/partner_api/v1/city_list')
    return Response.json([])
  }), status(404))
  await assert.rejects(display(url => Response.json(url.pathname.endsWith('city_list')
    ? [city] : { city: city.city, state: 'NY', country: city.country, posts: [] })), status(502))
  assert.equal(nextdoorDisplaySelection('city:../' + CITY, DISPLAY), undefined)
})

test('agency digest only returns posts whose provider author is from the selected agency', async () => {
  const selected = nextdoorDisplaySelection(`agency:${AGENCY}`, DISPLAY)
  const agencyPost = post('agency-post', { author: { agency_info: { id: Number(AGENCY) } } })
  const display = posts => readNextdoorDisplay(selected, DISPLAY, displayFetch('openid partner_api', url => {
    assert.equal(url.pathname, `/partner_api/v1/agency_digest/${AGENCY}`)
    return Response.json({ posts })
  }))
  assert.deepEqual((await display([agencyPost])).map(item => item.id), ['agency-post'])
  await assert.rejects(display([agencyPost, post('unrelated', { author: { agency_info: { id: 657558 } } })]), status(403))
  assert.equal(nextdoorDisplaySelection('agency:9007199254740992', DISPLAY), undefined)
})

test('Publish consent requests read scopes and exchanges only the initiating callback code', async () => {
  assert.throws(() => startNextdoorConsent(STATE, CALLBACK, DISPLAY), status(503))
  const { url, record } = startNextdoorConsent(STATE, CALLBACK, PUBLISH)
  const authorize = new URL(url)
  assert.equal(authorize.origin + authorize.pathname, 'https://www.nextdoor.com/v3/authorize/')
  assert.deepEqual(Object.fromEntries(authorize.searchParams), {
    client_id: 'publish-app', redirect_uri: CALLBACK, response_type: 'code', scope: 'openid post:read profile:read', state: STATE,
  })
  const callback = new URL(CALLBACK)
  callback.search = new URLSearchParams({ code: CODE, state: STATE }).toString()
  const exchange = posts => exchangeNextdoorConsent(CODE, callback, record, PUBLISH, (input, init) => {
    const request = new URL(input)
    if (request.origin === 'https://auth.nextdoor.com') {
      assert.equal(request.pathname, '/v2/token')
      assert.equal(init.headers.authorization, 'Basic ' + btoa('publish-app:publish-secret'))
      assert.deepEqual(Object.fromEntries(init.body), {
        grant_type: 'authorization_code', code: CODE, client_id: 'publish-app', redirect_uri: CALLBACK,
      })
      return token('publish-bearer')
    }
    assert.equal(init.headers.authorization, 'Bearer publish-bearer')
    if (request.href === 'https://nextdoor.com/external/api/partner/v1/me/') return Response.json(AUTHORIZED)
    assert.equal(request.href, 'https://nextdoor.com/external/api/partner/v1/post/')
    return posts
  })
  const issued = await exchange(Response.json({ posts: [] }))
  assert.equal(issued.account, ACTOR)
  assert.equal(issued.kind, 'session')
  await assert.rejects(exchange(new Response(null, { status: 403 })), status(403))
  const unreachable = () => assert.fail('A wrong callback must fail before contacting the provider.')
  for (const invalid of [`${CALLBACK}?code=${CODE}`, `${CALLBACK}?code=${CODE}&state=${STATE}&state=another`,
    `${CALLBACK}?code=${CODE}&state=wrong`, `https://elsewhere.test/oauth/feeds/callback?code=${CODE}&state=${STATE}`]) {
    await assert.rejects(exchangeNextdoorConsent(CODE, new URL(invalid), record, PUBLISH, unreachable), status(400))
  }
})

test('read-only Publish renewal uses a still-valid token and rejects scope or actor changes', async () => {
  const renew = me => refreshNextdoorGrant(SESSION, PUBLISH, (input, init) => {
    const url = new URL(input)
    if (url.origin === 'https://auth.nextdoor.com') {
      assert.deepEqual(Object.fromEntries(init.body), { grant_type: 'refresh_token', refresh_token: SESSION.token,
        scope: 'openid post:read profile:read' })
      return token('rotated-bearer')
    }
    assert.equal(init.headers.authorization, 'Bearer rotated-bearer')
    return Response.json(me)
  })
  assert.equal((await renew(AUTHORIZED)).token, 'rotated-bearer')
  await assert.rejects(renew({ ...AUTHORIZED, id: 'new-neighbor' }), status(403))
  await assert.rejects(renew({ ...AUTHORIZED, is_neighbor_profile: false, is_business_profile: true }), status(403))
  await assert.rejects(refreshNextdoorGrant({ ...SESSION, expiresAt: 1 }, PUBLISH,
    () => assert.fail('An expired token cannot be used as a refresh grant.')), status(401))
  await assert.rejects(refreshNextdoorGrant(SESSION, PUBLISH, () => Response.json({
    access_token: 'broader-token', token_type: 'Bearer', expires_in: 600, scope: 'openid post:read profile:read post:write',
  })), status(403))
})

test('own posts retain bounded body text and reject unselected authors and actor drift', async () => {
  assert.equal(nextdoorOwnSelection('self', ACTOR), true)
  assert.equal(nextdoorOwnSelection(`neighbor:${ACTOR}`, ACTOR), true)
  assert.equal(nextdoorOwnSelection('neighbor:someone-else', ACTOR), false)
  assert.equal(nextdoorOwnSelection(`agency:${AGENCY}`, ACTOR), false)
  const content = 'x'.repeat(8193)
  const read = (author, secondActor = ACTOR) => {
    let verifications = 0
    return readNextdoorOwnPosts(SESSION, PUBLISH, (input, init) => {
      const url = new URL(input)
      assert.equal(url.origin, 'https://nextdoor.com')
      assert.equal(init.headers.authorization, 'Bearer user-bearer')
      if (url.pathname === '/external/api/partner/v1/me/') {
        return Response.json({ ...AUTHORIZED, id: ++verifications === 1 ? ACTOR : secondActor })
      }
      assert.equal(verifications, 1)
      assert.equal(url.pathname + url.search, '/external/api/partner/v1/post/')
      return Response.json({ posts: [post('own', { author_id: author, body: content })], posts_length: 1 })
    })
  }
  const [item] = await read(ACTOR)
  assert.deepEqual(item.content, { text: content.slice(0, 8192), format: 'text', truncated: true })
  await assert.rejects(read('different'), status(403))
  await assert.rejects(read(ACTOR, 'different'), status(403))
})
