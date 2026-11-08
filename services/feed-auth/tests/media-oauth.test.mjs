import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assertMediaEnabled, exchangeMediaConsent, mediaOAuthProviders, mediaSelector, readMediaFeed,
  readNativeMedia, refreshMediaGrant, revokeMediaGrant, startMediaConsent,
} from '../src/media-oauth.mjs'

const CALLBACK = 'https://auth.moonweaveai.org/oauth/feeds/callback'
const PROVIDER_SESSION = { token: 'test-access', refresh: 'test-refresh', account: 'fixture-account', kind: 'session' }
const TRACK = {
  urn: 'soundcloud:tracks:42', title: 'Night Bus', permalink_url: 'https://soundcloud.com/artist/night-bus',
  created_at: '2026/01/15 15:40:49 +0000', description: 'An instrumental track.',
}
const ANIME = { id: 42, title: 'Paper Rockets', synopsis: 'A science club story.' }
const DEVIATION = {
  deviationid: 'ba502f26-1ff1-4cc4-b493-0cc01633f70d', title: 'Oak in Snow',
  url: 'https://www.deviantart.com/artist/art/Oak-in-Snow-123', published_time: '1768406400',
}
const MOD = {
  domain_name: 'skyrimspecialedition', mod_id: 42, name: 'Fixture mod', status: 'published',
  contains_adult_content: false, updated_timestamp: 1768406400, summary: 'New location.',
}
const blocked = async () => assert.fail('Unexpected provider request')
const status = expected => error => error instanceof Response && error.status === expected

function envFor(provider) {
  const prefix = 'FEED_' + provider.toUpperCase()
  return { [prefix + '_APPROVED']: 'true', [prefix + '_CLIENT_ID']: 'test-client', [prefix + '_CLIENT_SECRET']: 'test-secret' }
}

test('all publishers require separate approval and confidential app credentials', async () => {
  for (const [provider, config] of Object.entries(mediaOAuthProviders)) {
    assert.deepEqual(config, { exchange: 'media' })
    const env = envFor(provider)
    const prefix = 'FEED_' + provider.toUpperCase()
    for (const binding of ['APPROVED', 'CLIENT_ID', 'CLIENT_SECRET']) {
      const incomplete = { ...env }
      delete incomplete[prefix + '_' + binding]
      assert.throws(() => assertMediaEnabled(provider, incomplete), status(503))
      await assert.rejects(startMediaConsent(provider, 'state', CALLBACK, incomplete), status(503))
      await assert.rejects(refreshMediaGrant(provider, PROVIDER_SESSION, incomplete, blocked), status(503))
    }
  }
})

test('MAL confidential consent uses plain PKCE and provider-native user identity', async () => {
  const env = envFor('myanimelist')
  const { url, record } = await startMediaConsent('myanimelist', 'myanimelist.state', CALLBACK, env)
  const consent = new URL(url)
  assert.equal(consent.origin + consent.pathname, 'https://myanimelist.net/v1/oauth2/authorize')
  assert.equal(consent.searchParams.get('code_challenge_method'), 'plain')
  assert.equal(consent.searchParams.get('code_challenge'), record.verifier)
  assert.equal(consent.searchParams.get('redirect_uri'), CALLBACK)
  assert.equal(consent.searchParams.has('client_secret'), false)
  const calls = []
  const granted = await exchangeMediaConsent('myanimelist', 'fixture-code', record, env, async (url, init) => {
    calls.push(String(url))
    if (init.method === 'POST') {
      assert.deepEqual(Object.fromEntries(init.body), {
        grant_type: 'authorization_code', code: 'fixture-code', code_verifier: record.verifier,
        redirect_uri: CALLBACK, client_id: 'test-client', client_secret: 'test-secret',
      })
      return Response.json({ access_token: 'access', refresh_token: 'refresh', token_type: 'Bearer', expires_in: 2415600 })
    }
    assert.equal(init.headers.authorization, 'Bearer access')
    return Response.json({ id: 42, name: 'anime-fan' })
  })
  assert.deepEqual(calls, ['https://myanimelist.net/v1/oauth2/token', 'https://api.myanimelist.net/v2/users/@me'])
  assert.equal(granted.account, 'anime-fan')
  assert.equal(granted.refresh, 'refresh')
})

test('other media providers use independent S256 verifiers and provider-specific scopes', async () => {
  const scopes = { soundcloud: null, deviantart: 'basic browse user', nexusmods: 'openid profile' }
  for (const [provider, scope] of Object.entries(scopes)) {
    const env = envFor(provider)
    const { url, record } = await startMediaConsent(provider, provider + '.state', CALLBACK, env)
    const consent = new URL(url)
    assert.equal(consent.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(consent.searchParams.get('code_challenge'), Buffer.from(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(record.verifier)),
    ).toString('base64url'))
    assert.equal(consent.searchParams.get('scope'), scope)
    assert.equal(consent.searchParams.get('state'), provider + '.state')
    assert.equal(consent.searchParams.has('client_secret'), false)
    const again = await startMediaConsent(provider, provider + '.state2', CALLBACK, env)
    assert.notEqual(record.verifier, again.record.verifier)
  }
})

test('exchange rejects a mismatched grant issuer or pending provider before contacting the issuer', async () => {
  const env = envFor('nexusmods')
  const { record } = await startMediaConsent('nexusmods', 'nexusmods.state', CALLBACK, env)
  await assert.rejects(exchangeMediaConsent('nexusmods', 'code', record, env, blocked, 'https://example.org'), status(400))
  await assert.rejects(exchangeMediaConsent('soundcloud', 'code', record, env, blocked), status(400))
  await assert.rejects(startMediaConsent('nexusmods', 'state', 'https://auth.moonweaveai.org/callback?code=bad', env), status(400))
})

test('DeviantArt rejects a denied or unexpectedly broad consent scope', async () => {
  const env = envFor('deviantart')
  const { record } = await startMediaConsent('deviantart', 'deviantart.state', CALLBACK, env)
  for (const scope of ['basic user', 'basic browse user publish']) {
    const token = () => Response.json({ access_token: 'access', refresh_token: 'refresh', token_type: 'Bearer', expires_in: 3600, scope })
    await assert.rejects(exchangeMediaConsent('deviantart', 'code', record, env, token), status(403))
  }
})

test('S256 exchanges identify the signed-in user using the issuer-specific authorization scheme', async () => {
  for (const [provider, endpoint, identity, profile, scheme, scope] of [
    ['soundcloud', 'https://secure.soundcloud.com/oauth/token', 'https://api.soundcloud.com/me',
      { username: 'fixture-musician', urn: 'soundcloud:users:41' }, 'OAuth', undefined],
    ['deviantart', 'https://www.deviantart.com/oauth2/token', 'https://www.deviantart.com/api/v1/oauth2/user/whoami',
      { username: 'fixture-artist', userid: 'ba502f26-1ff1-4cc4-b493-0cc01633f70d' }, 'Bearer', 'user basic browse'],
    ['nexusmods', 'https://users.nexusmods.com/oauth/token', 'https://users.nexusmods.com/oauth/userinfo',
      { name: 'fixture-modder', sub: 'provider-stable-actor' }, 'Bearer', 'openid profile'],
  ]) {
    const env = envFor(provider)
    const { record } = await startMediaConsent(provider, provider + '.state', CALLBACK, env)
    const grant = await exchangeMediaConsent(provider, 'test-code', record, env, async (url, init) => {
      if (init.method === 'POST') {
        assert.equal(url, endpoint)
        assert.equal(init.body.get('code_verifier'), record.verifier)
        return Response.json({ token_type: scheme, access_token: 'access', refresh_token: 'refresh', expires_in: 3600, scope })
      }
      assert.equal(url.href, identity)
      assert.equal(init.headers.authorization, scheme + ' access')
      return Response.json(profile)
    })
    assert.equal(grant.account, profile.username ?? profile.name)
  }
})

test('SoundCloud refresh rotates the single-use refresh token and translates invalid_grant', async () => {
  const env = envFor('soundcloud')
  const session = { ...PROVIDER_SESSION, extra: { actorId: 'soundcloud:users:41' } }
  const grant = await refreshMediaGrant('soundcloud', session, env, async (url, init) => {
    if (init.method !== 'POST') {
      assert.equal(url.href, 'https://api.soundcloud.com/me')
      assert.equal(init.headers.authorization, 'OAuth rotated-access')
      return Response.json({ username: 'renamed-account', urn: 'soundcloud:users:41' })
    }
    assert.equal(url, 'https://secure.soundcloud.com/oauth/token')
    assert.deepEqual(Object.fromEntries(init.body), {
      grant_type: 'refresh_token', refresh_token: 'test-refresh', client_id: 'test-client', client_secret: 'test-secret',
    })
    return Response.json({ access_token: 'rotated-access', refresh_token: 'rotated-refresh', token_type: 'OAuth', expires_in: 3600 })
  })
  assert.equal(grant.account, PROVIDER_SESSION.account)
  assert.equal(grant.refresh, 'rotated-refresh')
  assert.equal(grant.token, 'rotated-access')
  await assert.rejects(refreshMediaGrant('soundcloud', grant, env,
    async () => Response.json({ error: 'invalid_grant' }, { status: 400 })), status(401))
  await assert.rejects(refreshMediaGrant('soundcloud', grant, env, async (_url, init) => init.method === 'POST'
    ? Response.json({ access_token: 'different-token', token_type: 'OAuth', expires_in: 3600 })
    : Response.json({ username: 'renamed-account', urn: 'soundcloud:users:42' })), status(403))
})

test('disconnect uses SoundCloud app revocation and DeviantArt per-grant revocation', async () => {
  await revokeMediaGrant('soundcloud', PROVIDER_SESSION, {}, async (url, init) => {
    assert.equal(url, 'https://api.soundcloud.com/disconnect')
    assert.equal(init.headers.authorization, 'OAuth test-access')
    assert.equal(init.method, 'POST')
    return new Response(null, { status: 204 })
  })
  await revokeMediaGrant('deviantart', PROVIDER_SESSION, {}, async (url, init) => {
    assert.equal(url, 'https://www.deviantart.com/oauth2/revoke')
    assert.deepEqual(Object.fromEntries(init.body), { token: 'test-refresh', revoke_refresh_only: 'true' })
    return Response.json({ success: true })
  })
})

test('SoundCloud followed tracks and tag browse use independent native selectors', async () => {
  const read = async (flow, resource, pathname, response) => readMediaFeed('soundcloud', flow, resource, PROVIDER_SESSION,
    async (url, init) => {
      assert.equal(url.origin, 'https://api.soundcloud.com')
      assert.equal(url.pathname, pathname)
      assert.equal(url.searchParams.get('tags'), resource ?? null)
      assert.equal(init.headers.authorization, 'OAuth test-access')
      return Response.json(response)
    })
  const following = await read('F2', undefined, '/me/followings/tracks', [TRACK, TRACK])
  assert.deepEqual(following.map(item => item.id), [TRACK.urn])
  const tag = await read('F3', 'lo-fi', '/tracks', {
    collection: [{ ...TRACK, urn: 'soundcloud:tracks:43' }], next_href: 'https://example.org/credentials',
  })
  assert.deepEqual(tag.map(item => item.id), ['soundcloud:tracks:43'])
})

test('MAL accepts a real empty suggestion response and keeps valid ranked suggestions', async () => {
  const read = async data => readMediaFeed('myanimelist', 'F1', undefined, PROVIDER_SESSION, async (url, init) => {
    assert.equal(url.pathname, '/v2/anime/suggestions')
    assert.equal(init.headers.authorization, 'Bearer test-access')
    return Response.json({ data, paging: {} })
  })
  assert.deepEqual(await read([]), [])
  assert.deepEqual((await read([{ node: ANIME }])).map(item => item.id), ['42'])
  await assert.rejects(read([{ ranking: { rank: 1 } }]), status(502))
})

test('DeviantArt watched works and per-tag results are separate endpoints', async () => {
  for (const [flow, resource, path] of [
    ['F2', undefined, '/api/v1/oauth2/browse/deviantsyouwatch'],
    ['F3', 'winterscape', '/api/v1/oauth2/browse/tags'],
  ]) {
    const items = await readMediaFeed('deviantart', flow, resource, PROVIDER_SESSION, async (url, init) => {
      assert.equal(url.origin, 'https://www.deviantart.com')
      assert.equal(url.pathname, path)
      assert.equal(url.searchParams.get('tag'), resource ?? null)
      assert.equal(init.headers.authorization, 'Bearer test-access')
      return Response.json({ results: [DEVIATION], has_more: false, next_offset: null })
    })
    assert.equal(items[0].id, DEVIATION.deviationid)
    assert.equal(items[0].publishedAt, '2026-01-14T16:00:00.000Z')
  }
})

test('Nexus Mods enriches watched mod IDs and separates equal IDs in different games', async () => {
  const items = await readMediaFeed('nexusmods', 'F2', undefined, PROVIDER_SESSION, async (url, init) => {
    assert.equal(init.headers.authorization, 'Bearer test-access')
    if (url.pathname === '/v1/user/tracked_mods.json') {
      return Response.json([
        { domain_name: 'skyrimspecialedition', mod_id: 42 },
        { domain_name: 'fallout4', mod_id: 42 },
        { domain_name: 'skyrimspecialedition', mod_id: 42 },
      ])
    }
    const [, game] = /^\/v1\/games\/([^/]+)\/mods\/42\.json$/.exec(url.pathname)
    return Response.json({ ...MOD, domain_name: game })
  })
  assert.deepEqual(items.map(item => item.id), ['skyrimspecialedition:42', 'fallout4:42'])
})

test('unrelated feed scopes, unsafe tags and foreign object IDs fail before provider access', async () => {
  for (const provider of ['soundcloud', 'deviantart']) {
    assert.throws(() => mediaSelector(provider, 'F1', undefined), status(400))
    for (const tag of [undefined, 'https://example.org', 'tag1,tag2', ' space', 'a'.repeat(81)]) {
      await assert.rejects(readMediaFeed(provider, 'F3', tag, PROVIDER_SESSION, blocked), status(400))
    }
  }
  await assert.rejects(readMediaFeed('nexusmods', 'F2', 'other-account', PROVIDER_SESSION, blocked), status(400))
  await assert.rejects(readNativeMedia('nexusmods', 'detail', 'fallout4/../user:42', PROVIDER_SESSION, blocked), status(400))
  await assert.rejects(readNativeMedia('myanimelist', 'detail', 'https://example.org/anime/1', PROVIDER_SESSION, blocked), status(400))
})

test('provider access, malformed responses and throttling remain visible', async () => {
  const request = (provider, responder) => readMediaFeed(provider, 'F2', undefined, PROVIDER_SESSION, responder)
  await assert.rejects(request('soundcloud', async () => new Response(null, { status: 401 })), status(401))
  await assert.rejects(request('deviantart', async () => Response.json({ messages: [] })), status(502))
  await assert.rejects(request('soundcloud', async () => new Response('unavailable', { status: 503 })), status(502))
  await assert.rejects(request('nexusmods', async () => new Response(null, { status: 429, headers: { 'retry-after': '17' } })),
    error => status(429)(error) && error.headers.get('retry-after') === '17')
})

test('native search and detail use provider-specific stable identities', async () => {
  for (const [provider, listPath, list, detailPath, detail, id] of [
    ['soundcloud', '/tracks', { collection: [TRACK] }, '/tracks/soundcloud%3Atracks%3A42', TRACK, TRACK.urn],
    ['myanimelist', '/v2/anime', { data: [{ node: ANIME }] }, '/v2/anime/42', ANIME, '42'],
    ['deviantart', '/api/v1/oauth2/browse/home', { results: [DEVIATION] },
      '/api/v1/oauth2/deviation/' + DEVIATION.deviationid, DEVIATION, DEVIATION.deviationid],
    ['nexusmods', '/v2/graphql', { data: { mods: { nodes: [
      { modId: MOD.mod_id, name: MOD.name, status: MOD.status, adultContent: false, game: { domainName: MOD.domain_name } },
    ] } } }, '/v1/games/skyrimspecialedition/mods/42.json', MOD, 'skyrimspecialedition:42'],
  ]) {
    const [hit] = await readNativeMedia(provider, 'search', 'needle & thread', PROVIDER_SESSION, async (url, init) => {
      assert.equal(url.pathname, listPath)
      if (provider === 'nexusmods') {
        assert.equal(init.method, 'POST')
        assert.deepEqual(JSON.parse(init.body).variables, { term: 'needle & thread' })
      } else {
        assert.equal(url.searchParams.get('q'), 'needle & thread')
      }
      return Response.json(list)
    })
    assert.equal(hit.id, id)
    const [item] = await readNativeMedia(provider, 'detail', id, PROVIDER_SESSION, async url => {
      assert.equal(url.pathname, detailPath)
      return Response.json(detail)
    })
    assert.equal(item.id, id)
  }
  await assert.rejects(readNativeMedia('soundcloud', 'detail', 'soundcloud:tracks:43', PROVIDER_SESSION,
    async () => Response.json(TRACK)), status(502))
})

test('DeviantArt detail requests expanded literature text for the selected work', async () => {
  const [item] = await readNativeMedia('deviantart', 'detail', DEVIATION.deviationid, PROVIDER_SESSION, async url => {
    assert.equal(url.searchParams.get('expand'), 'deviation.fulltext')
    return Response.json({
      ...DEVIATION, excerpt: 'Short excerpt', text_content: { body: { type: 'html', markup: '<p>Expanded work</p>' } },
    })
  })
  assert.deepEqual(item.content, { format: 'html', text: '<p>Expanded work</p>' })
})
