import assert from 'node:assert/strict'
import { load } from './desktop-template.mjs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { appleMusicDevicePage, createAppleMusicDeviceBridge } from '../src/apple-music.mjs'

const ORIGIN = 'https://auth.moonweaveai.org'
const PAGE = ORIGIN + '/oauth/feeds/applemusic/device'
const API = 'https://api.music.apple.com'
const STORE = { data: [{ id: 'us', type: 'storefronts' }] }
const CATALOG = {
  id: '123', type: 'songs', attributes: {
    name: 'First track', artistName: 'Fixture artist', url: 'https://music.apple.com/us/album/fixture/12?i=123&at=remove',
  },
}
const LIBRARY = { id: 'i.123', type: 'library-songs', attributes: { name: 'Imported track' } }
const fail = () => assert.fail('Unexpected Apple Music request')

async function fixtureKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey)
  const pem = '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(der).toString('base64') + '\n-----END PRIVATE KEY-----'
  return {
    key: pair.publicKey,
    env: {
      FEED_APPLEMUSIC_APPROVED: 'true',
      FEED_APPLEMUSIC_TEAM_ID: 'AAAAAA0000',
      FEED_APPLEMUSIC_KEY_ID: 'BBBBBB0000',
      FEED_APPLEMUSIC_PRIVATE_KEY: pem,
    },
  }
}

test('publisher gate requires approval, identifiers, and a usable Media Services key', async () => {
  const { env } = await fixtureKey()
  for (const name of Object.keys(env)) {
    const partial = { ...env }
    delete partial[name]
    const denied = await appleMusicDevicePage(new Request(PAGE), partial)
    assert.equal(denied.status, 503)
    assert.equal(await denied.text(), '')
    assert.equal(denied.headers.get('cache-control'), 'no-store')
  }
  assert.equal((await appleMusicDevicePage(new Request(PAGE), { ...env, FEED_APPLEMUSIC_PRIVATE_KEY: 'bad' })).status, 503)
  for (const req of [
    new Request(PAGE + '?token=bad'),
    new Request(PAGE, { method: 'POST', body: 'fixture' }),
    new Request(PAGE.replace(ORIGIN, 'https://example.org')),
  ]) assert.equal((await appleMusicDevicePage(req, env)).status, 400)
})

test('hosted page loads official MusicKit and exposes only a short-lived origin-bound developer JWT', async () => {
  const { env, key } = await fixtureKey()
  const response = await appleMusicDevicePage(new Request(PAGE), env)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups')
  const csp = response.headers.get('content-security-policy')
  assert.ok(csp.includes("frame-ancestors 'none'"))
  assert.ok(!csp.includes(ORIGIN))
  assert.ok(!csp.includes("'unsafe-inline'"))
  const html = await response.text()
  assert.ok(html.includes('https://js-cdn.music.apple.com/musickit/v3/musickit.js'))
  assert.ok(!html.includes(env.FEED_APPLEMUSIC_PRIVATE_KEY))
  const [header, claims, signature] = /"([\w-]+)\.([\w-]+)\.([\w-]+)"/.exec(html).slice(1)
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'ES256', kid: env.FEED_APPLEMUSIC_KEY_ID })
  const decoded = JSON.parse(Buffer.from(claims, 'base64url'))
  assert.equal(decoded.iss, env.FEED_APPLEMUSIC_TEAM_ID)
  assert.deepEqual(decoded.origin, [ORIGIN])
  assert.equal(decoded.exp - decoded.iat, 600)
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
    Buffer.from(signature, 'base64url'), new TextEncoder().encode(header + '.' + claims)))
})

test('Worker serves the fixed device page before accessing broker session storage', async () => {
  const hooks = registerHooks({
    load,
    resolve(specifier, context, next) {
      if (specifier !== 'cloudflare:workers') return next(specifier, context)
      return { url: 'data:text/javascript,export class DurableObject {}', shortCircuit: true }
    },
  })
  const { default: worker } = await import('../src/index.mjs').finally(() => hooks.deregister())
  const { env } = await fixtureKey()
  assert.equal((await worker.fetch(new Request(PAGE), {})).status, 503)
  const response = await worker.fetch(new Request(PAGE), env)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /Connect Apple Music/)
  const submitted = await worker.fetch(new Request(PAGE, { method: 'POST', body: 'fixture-music-user-token' }), env)
  assert.equal(submitted.status, 404)
})

test('the device page authorizes and disconnects through the official SDK on user clicks', async () => {
  const { env } = await fixtureKey()
  const html = await (await appleMusicDevicePage(new Request(PAGE), env)).text()
  const code = /<script nonce="[^"]+">([\s\S]+?)<\/script>/.exec(html)[1]
  const buttons = new Map(['connect', 'disconnect', 'status'].map(id => [id, {
    addEventListener: (_type, callback) => clicks.set(id, callback),
  }]))
  const clicks = new Map()
  let onLoad
  let authorizations = 0
  let disconnects = 0
  const music = {
    isAuthorized: false,
    async authorize() { authorizations++; this.isAuthorized = true },
    async unauthorize() { disconnects++; this.isAuthorized = false },
  }
  const browser = {
    navigator: { language: 'zh-CN' },
    document: {
      getElementById: id => buttons.get(id),
      addEventListener(type, callback) {
        assert.equal(type, 'musickitloaded')
        onLoad = callback
      },
    },
    MusicKit: {
      async configure(config) {
        assert.equal(config.app.name, 'Orsus Feeds')
        assert.equal(config.developerToken.split('.').length, 3)
      },
      getInstance: () => music,
    },
    fetch: fail,
    setTimeout,
    clearTimeout,
  }
  runInNewContext(code, browser)
  onLoad()
  const settle = () => new Promise(resolve => setImmediate(resolve))
  await settle()
  assert.equal(authorizations, 0)
  assert.equal(await browser.orsusAppleMusicDevice.read(), null)
  clicks.get('connect')()
  await settle()
  assert.equal(authorizations, 1)
  assert.equal(buttons.get('disconnect').hidden, false)
  clicks.get('disconnect')()
  await settle()
  assert.equal(disconnects, 1)
  assert.equal(buttons.get('disconnect').hidden, true)
})

test('device-local reads keep library, recent track, and recent resource identities separate', async () => {
  const userToken = 'music-user-fixture'
  const music = { isAuthorized: true, musicUserToken: userToken }
  const calls = []
  const bridge = createAppleMusicDeviceBridge(music, async (url, init) => {
    assert.equal(url.origin, API)
    assert.equal(init.headers['music-user-token'], userToken)
    assert.equal(init.headers.authorization, 'Bearer fixture-developer')
    assert.equal(init.redirect, 'error')
    calls.push(url.pathname)
    if (url.pathname === '/v1/me/storefront') return Response.json(STORE)
    assert.equal(url.searchParams.get('limit'), '10')
    if (url.pathname === '/v1/me/library/songs') return Response.json({ data: [LIBRARY] })
    if (url.pathname === '/v1/me/recent/played/tracks') {
      assert.equal(url.searchParams.get('types'), 'library-music-videos,library-songs,music-videos,songs')
      return Response.json({ data: [CATALOG] })
    }
    assert.equal(url.searchParams.get('types'), 'artists,curators,albums,library-albums,playlists,library-playlists,stations')
    return Response.json({ data: [{ ...CATALOG, id: '12', type: 'albums' }] })
  }, 'fixture-developer')
  const actor = await bridge.actor()
  assert.match(actor, /^[a-f\d]{64}$/)
  const items = await bridge.read()
  assert.deepEqual(items.map(item => item.id), ['library:library-songs:i.123', 'recent-track:songs:123', 'recent-resource:albums:12'])
  assert.equal(items[1].url, 'https://music.apple.com/us/album/fixture/12?i=123')
  assert.deepEqual(calls, ['/v1/me/storefront', '/v1/me/library/songs', '/v1/me/recent/played/tracks', '/v1/me/recent/played'])
  assert.ok(!JSON.stringify({ actor, items }).includes(userToken))
  music.musicUserToken = 'different-fixture-grant'
  const second = createAppleMusicDeviceBridge(music, async () => Response.json(STORE), 'fixture-developer')
  assert.notEqual(await second.actor(), actor)
})

test('signed-out, revoked, and changed grants never yield library rows', async () => {
  const signedOut = createAppleMusicDeviceBridge({ isAuthorized: false }, fail, 'fixture-developer')
  assert.equal(await signedOut.actor(), null)
  assert.equal(await signedOut.read(), null)
  const music = { isAuthorized: true, musicUserToken: 'old-fixture-grant' }
  const revoked = createAppleMusicDeviceBridge(music, async () => new Response(null, { status: 403 }), 'fixture-developer')
  assert.equal(await revoked.actor(), null)
  const changed = createAppleMusicDeviceBridge(music, async () => {
    music.musicUserToken = 'new-fixture-grant'
    return Response.json({ data: [] })
  }, 'fixture-developer')
  assert.equal(await changed.read(), null)
})

test('library search and item detail are fixed Apple APIs bound to the input ID', async () => {
  const bridge = createAppleMusicDeviceBridge({ isAuthorized: true, musicUserToken: 'fixture' }, async url => {
    assert.equal(url.origin, API)
    if (url.pathname === '/v1/me/library/search') {
      assert.equal(url.searchParams.get('term'), 'test & query')
      assert.equal(url.searchParams.get('types'), 'library-songs')
      return Response.json({ results: { 'library-songs': { data: [LIBRARY] } } })
    }
    if (url.pathname === '/v1/me/library/songs/i.123') {
      return Response.json({ data: [LIBRARY] })
    }
    if (url.pathname === '/v1/me/storefront') return Response.json(STORE)
    assert.equal(url.pathname, '/v1/catalog/us/songs/123')
    return Response.json({ data: [CATALOG] })
  }, 'fixture-developer')
  const [hit] = await bridge.search('test & query')
  assert.equal(hit.id, 'library:library-songs:i.123')
  assert.deepEqual(await bridge.detail(hit.id), [hit])
  assert.equal((await bridge.detail('recent-track:songs:123'))[0].id, 'recent-track:songs:123')
  await assert.rejects(bridge.detail('library:songs:123'), /Invalid Apple Music item/)
  await assert.rejects(bridge.detail('library:library-songs:../x'), /Invalid Apple Music item/)
  await assert.rejects(bridge.detail('library:library-songs:..'), /Invalid Apple Music item/)
})

test('personal recommendations read only the official user recommendation relationships', async () => {
  const playlist = { id: 'pl.pm-fixture', type: 'playlists', attributes: { name: 'Personal mix' } }
  const music = { isAuthorized: true, musicUserToken: 'fixture' }
  const read = (data) => createAppleMusicDeviceBridge(music, async url => {
    assert.equal(url.pathname, '/v1/me/recommendations')
    assert.equal(url.searchParams.get('include'), 'contents')
    return Response.json({ data })
  }, 'fixture-developer').recommendations()
  const group = { type: 'personal-recommendation', relationships: { contents: { data: [playlist, playlist] } } }
  assert.deepEqual(await read([group]), [{ id: 'recommendation:playlists:pl.pm-fixture', title: 'Personal mix' }])
  await assert.rejects(read([{ type: 'charts', relationships: group.relationships }]), /invalid recommendation group/)
})
