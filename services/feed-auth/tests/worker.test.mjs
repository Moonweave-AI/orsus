import assert from 'node:assert/strict'
import { createHash, timingSafeEqual } from 'node:crypto'
import { load } from './desktop-template.mjs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const hooks = registerHooks({
  load,
  resolve(specifier, context, nextResolve) {
    if (specifier !== 'cloudflare:workers') return nextResolve(specifier, context)
    return {
      url: 'data:text/javascript,' + encodeURIComponent('export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env } }'),
      shortCircuit: true,
    }
  },
})
const { default: worker, FeedSession } = await import('../src/index.mjs')
hooks.deregister()

const PROOF = 'A'.repeat(43)
const VERIFIER = 'V'.repeat(43)

function harness(secrets, legacy = new Map()) {
  const stores = new Map()
  const active = new Map()
  const env = {
    ...secrets,
    SESSIONS: { get: async key => legacy.get(key), delete: async key => legacy.delete(key) },
    FEED_SESSIONS: {
      idFromName: name => name,
      get(id) {
        if (!stores.has(id)) stores.set(id, new Map())
        const values = stores.get(id)
        const ctx = {
          storage: {
            get: async key => structuredClone(values.get(key)),
            put: async (key, value) => values.set(key, structuredClone(value)),
            setAlarm: async () => {},
            delete: async key => values.delete(key),
          },
        }
        if (!active.has(id)) active.set(id, new FeedSession(ctx, env))
        return active.get(id)
      },
    },
  }
  return {
    restart: () => active.clear(),
    request(state, operation, { proof = PROOF, fields = {}, query = {} } = {}) {
      const get = operation === 'status' || operation === 'callback' || operation.endsWith('/callback')
      const url = new URL('/oauth/feeds/' + operation, 'https://auth.moonweaveai.org')
      if (get) url.search = new URLSearchParams({ state, ...query })
      return worker.fetch(new Request(url, {
        method: get ? 'GET' : 'POST',
        headers: proof ? { authorization: 'Bearer ' + proof } : {},
        ...(!get && { body: JSON.stringify({ state, ...fields }) }),
      }), env)
    },
  }
}

test('exchanges the registered GitHub client and checks proof independently of the callback state', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.pathname === '/login/oauth/access_token') {
      const payload = JSON.parse(init.body)
      assert.equal(payload.client_id, 'public-github-app')
      assert.equal(payload.code_verifier, VERIFIER)
      return Response.json({ access_token: 'provider-token' })
    }
    if (init.method === 'DELETE') {
      assert.equal(url.pathname, '/applications/public-github-app/token')
      assert.equal(JSON.parse(init.body).access_token, 'provider-token')
      return new Response(null, { status: 204 })
    }
    assert.equal(init.headers.authorization, 'Bearer provider-token')
    if (url.pathname === '/user') return Response.json({ login: 'octocat' })
    assert.equal(url.pathname, '/users/octocat/received_events')
    return Response.json([{
      id: '21', type: 'PullRequestEvent', actor: { login: 'hubot' }, repo: { name: 'hubot/project' },
      created_at: '2026-11-05T09:00:00Z', payload: { pull_request: { title: 'Fix rendering', body: 'Changes rendering.', html_url: 'https://github.com/hubot/project/pull/1' } },
    }])
  })
  const app = harness({ FEED_GITHUB_CLIENT_ID: 'public-github-app', FEED_GITHUB_CLIENT_SECRET: 'fixture' })
  const state = 'github.' + 'G'.repeat(43)
  const start = () => app.request(state, 'prepare', { fields: { verifier: VERIFIER } })
  const callback = () => app.request(state, 'callback', { proof: '', query: { code: 'github-code' } })
  assert.equal((await callback()).status, 410)
  assert.deepEqual(await (await start()).json(), { ok: true, proofRequired: true, clientId: 'public-github-app' })
  assert.equal((await app.request(state, 'status')).status, 202)
  const connected = await callback()
  assert.equal(connected.status, 200)
  assert.match(connected.headers.get('content-type'), /^text\/html/)
  const html = await connected.text()
  assert.match(html, /<h1>Feeds connected<\/h1>/)
  assert.match(html, /href="orsus:\/\/open"/)
  assert.ok(!html.includes('github-code') && !html.includes(state))
  assert.equal((await app.request(state, 'status', { proof: '' })).status, 404)
  assert.equal((await app.request(state, 'read', { proof: 'N'.repeat(43), fields: { flow: 'F2' } })).status, 404)
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: 'octocat' })
  assert.equal((await callback()).status, 410)
  app.restart()
  assert.deepEqual(await (await app.request(state, 'read', { fields: { flow: 'F2' } })).json(), {
    items: [{ id: '21', title: 'hubot · Pull Request · Fix rendering', url: 'https://github.com/hubot/project/pull/1',
      publishedAt: '2026-11-05T09:00:00Z', content: { text: 'Changes rendering.', format: 'text' } }],
  })
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  app.restart()
  assert.equal((await app.request(state, 'read', { fields: { flow: 'F2' } })).status, 410)
})

test('rotates an expiring access token once and surfaces provider rate limits without an empty success', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  let refreshes = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.pathname === '/api/token') {
      if (init.body.get('grant_type') === 'authorization_code') {
        return Response.json({ access_token: 'expiring', refresh_token: 'initial-refresh', expires_in: 10 })
      }
      assert.equal(init.body.get('refresh_token'), 'initial-refresh')
      refreshes++
      return Response.json({ access_token: 'fresh', refresh_token: 'rotated-refresh', expires_in: 3600 })
    }
    if (url.pathname === '/v1/me') return Response.json({ display_name: 'Listener' })
    assert.equal(url.pathname, '/v1/me/following')
    assert.equal(init.headers.authorization, 'Bearer fresh')
    return new Response(null, { status: 429, headers: { 'Retry-After': '10' } })
  })
  const app = harness({ FEED_SPOTIFY_CLIENT_ID: 'spotify-app', FEED_SPOTIFY_CLIENT_SECRET: 'fixture' })
  const state = 'spotify.' + 'S'.repeat(43)
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'spotify-code' } })).status, 200)
  const read = () => app.request(state, 'read', { fields: { flow: 'F2' } })
  const responses = await Promise.all([read(), read()])
  assert.deepEqual(responses.map(r => r.status), [429, 429])
  assert.deepEqual(responses.map(r => r.headers.get('retry-after')), ['10', '10'])
  assert.equal(refreshes, 1)
})

test('persists consent denial and refuses unconfigured issuer applications', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const app = harness({ FEED_GITHUB_CLIENT_ID: 'github-app', FEED_GITHUB_CLIENT_SECRET: 'fixture' })
  const state = 'github.' + 'G'.repeat(43)
  assert.equal((await app.request('codeberg.' + 'C'.repeat(43), 'prepare', { fields: { verifier: VERIFIER } })).status, 503)
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  const denied = await app.request(state, 'callback', { proof: '', query: { error: 'access_denied' } })
  assert.equal(denied.status, 403)
  assert.match(await denied.text(), /data-outcome="denied"/)
  assert.equal((await app.request(state, 'status')).status, 403)
})

test('refuses a Bluesky identity that redirects credential requests outside official hosts', async (t) => {
  const expected = ['public.api.bsky.app', 'plc.directory']
  t.mock.method(globalThis, 'fetch', async (target) => {
    const url = new URL(target)
    assert.equal(url.hostname, expected.shift())
    if (url.hostname === 'public.api.bsky.app') return Response.json({ did: 'did:plc:' + 'a'.repeat(24) })
    return Response.json({ service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://127.0.0.1' }] })
  })
  const app = harness({})
  const state = 'bluesky.' + 'B'.repeat(43)
  assert.equal((await app.request(state, 'start', { fields: { verifier: VERIFIER, handle: 'fixture.bsky.social' } })).status, 403)
  assert.deepEqual(expected, [])
})

test('imports only active legacy sessions and disconnect stays final after restarting', async (t) => {
  const active = 'github.' + 'A'.repeat(43)
  const pending = 'github.' + 'P'.repeat(43)
  const legacy = new Map([
    ['session:' + active, { kind: 'session', token: 'old-token', account: 'existing' }],
    ['session:' + pending, { kind: 'pending', verifier: VERIFIER }],
  ])
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    assert.equal(init.headers.authorization, 'Bearer old-token')
    const url = new URL(target)
    if (url.pathname === '/user') return Response.json({ login: 'renamed' })
    assert.equal(url.pathname, '/users/renamed/received_events')
    return Response.json([])
  })
  const app = harness({ FEED_GITHUB_CLIENT_ID: 'github-app', FEED_GITHUB_CLIENT_SECRET: 'fixture' }, legacy)
  assert.equal((await app.request(pending, 'callback', { proof: '', query: { code: 'unprepared' } })).status, 410)
  assert.equal((await app.request(pending, 'prepare', { proof: '', fields: { verifier: VERIFIER } })).status, 400)
  assert.equal((await app.request(active, 'read', { proof: '', fields: { flow: 'F2' } })).status, 200)
  assert.equal((await app.request(active, 'disconnect', { proof: '', fields: { retireOnly: 'true' } })).status, 204)
  assert.equal(legacy.has('session:' + active), false)
  legacy.set('session:' + active, { kind: 'session', token: 'old-token', account: 'stale-copy' })
  app.restart()
  assert.equal((await app.request(active, 'read', { proof: '', fields: { flow: 'F2' } })).status, 410)
})

test('reads the Tumblr dashboard with the registered app ID and an exact post identifier', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.hostname, 'api.tumblr.com')
    if (url.pathname === '/v2/oauth2/token') {
      assert.equal(init.body.get('client_id'), 'tumblr-app')
      assert.equal(init.body.get('grant_type'), 'authorization_code')
      return Response.json({ access_token: 'tumblr-token', refresh_token: 'refresh', expires_in: 3600 })
    }
    assert.equal(init.headers.authorization, 'Bearer tumblr-token')
    if (url.pathname === '/v2/user/info') return Response.json({ response: { user: { name: 'blog-owner' } } })
    assert.equal(url.pathname, '/v2/user/dashboard')
    return Response.json({ response: { posts: [{
      id_string: '9007199254740993', post_url: 'https://a.tumblr.com/post/9007199254740993',
      summary: 'Post summary', body: '<p>Post body</p>', timestamp: 1_750_000_000,
    }] } })
  })
  const app = harness({ FEED_TUMBLR_CLIENT_ID: 'tumblr-app', FEED_TUMBLR_CLIENT_SECRET: 'fixture' })
  const state = 'tumblr.' + 'T'.repeat(43)
  assert.deepEqual(await (await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).json(), {
    ok: true, proofRequired: true, clientId: 'tumblr-app',
  })
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'code' } })).status, 200)
  const response = await app.request(state, 'read', { fields: { flow: 'F2' } })
  assert.deepEqual(await response.json(), { items: [{
    id: '9007199254740993', title: 'Post summary', url: 'https://a.tumblr.com/post/9007199254740993',
    content: { text: '<p>Post body</p>', format: 'html' }, publishedAt: '2025-06-15T15:06:40.000Z',
  }] })
})

test('reads Disqus forum rankings and author posts using the public application key only', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.hostname, 'disqus.com')
    if (url.pathname === '/api/oauth/2.0/access_token/') return Response.json({ access_token: 'private-token', username: 'owner', expires_in: 3600 })
    assert.equal(init.headers, undefined)
    assert.equal(url.searchParams.get('api_key'), 'disqus-app')
    assert.equal(url.searchParams.has('access_token'), false)
    if (url.pathname === '/api/3.0/threads/listPopular.json') {
      assert.equal(url.searchParams.get('forum'), 'forum-slug')
      assert.equal(url.searchParams.get('interval'), '7d')
      return Response.json({ code: 0, response: [{ id: '1', clean_title: 'A popular discussion' }] })
    }
    assert.equal(url.pathname, '/api/3.0/users/listPosts.json')
    assert.equal(url.searchParams.get('user:username'), 'writer')
    return Response.json({ code: 0, response: [{ id: '2', raw_message: 'The author comment' }] })
  })
  const app = harness({ FEED_DISQUS_CLIENT_ID: 'disqus-app', FEED_DISQUS_CLIENT_SECRET: 'fixture' })
  const state = 'disqus.' + 'D'.repeat(43)
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'code' } })).status, 200)
  const popular = await app.request(state, 'read', { fields: { flow: 'F4', resource: 'forum-slug' } })
  assert.deepEqual(await popular.json(), { items: [{ id: '1', title: 'A popular discussion' }] })
  const posts = await app.request(state, 'read', { fields: { flow: 'F5', resource: '@writer' } })
  assert.deepEqual(await posts.json(), { items: [{ id: '2', title: 'The author comment', content: { text: 'The author comment', format: 'text' } }] })
})

test('combines Codeberg dashboard activity and followed authors without collecting commit identities', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const repo = { full_name: 'alice/project', html_url: 'https://codeberg.org/alice/project' }
  const event = {
    id: 10, op_type: 'commit_repo', repo, act_user: { login: 'alice' }, ref_name: 'refs/heads/main',
    created: '2026-11-04T10:00:00+01:00', content: JSON.stringify({ HeadCommit: { Message: 'Fix rendering', AuthorEmail: 'private@example.com' } }),
  }
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.pathname === '/login/oauth/access_token') return Response.json({ access_token: 'codeberg-token' })
    assert.equal(init.headers.authorization, 'Bearer codeberg-token')
    if (url.pathname === '/api/v1/user') return Response.json({ login: 'owner' })
    if (url.pathname === '/api/v1/user/following') return Response.json([{ login: 'alice' }])
    if (url.pathname === '/api/v1/users/owner/activities/feeds') return Response.json([event])
    assert.equal(url.pathname, '/api/v1/users/alice/activities/feeds')
    assert.equal(url.searchParams.get('only-performed-by'), 'true')
    return Response.json([{ ...event, id: 11 }, {
      ...event, id: 12, op_type: 'create_issue', content: '["1","Fix typography"]', created: '2026-11-05T10:00:00+01:00',
    }])
  })
  const app = harness({ FEED_CODEBERG_CLIENT_ID: 'codeberg-app', FEED_CODEBERG_CLIENT_SECRET: 'fixture' })
  const state = 'codeberg.' + 'C'.repeat(43)
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'code' } })).status, 200)
  const response = await app.request(state, 'read', { fields: { flow: 'F2' } })
  const body = await response.json()
  assert.deepEqual(body.items.map(item => [item.id, item.content.text]), [['12', 'Fix typography'], ['10', 'Fix rendering']])
  assert.equal(JSON.stringify(body).includes('private@example.com'), false)
})

test('reads Vimeo following video activities instead of account profiles', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.pathname === '/oauth/access_token') return Response.json({ access_token: 'vimeo-token' })
    assert.equal(init.headers.authorization, 'Bearer vimeo-token')
    if (url.pathname === '/me') return Response.json({ name: 'Owner' })
    assert.equal(url.pathname, '/me/feed')
    assert.equal(url.searchParams.get('type'), 'following')
    return Response.json({ data: [{ time: '2026-11-05T09:00:00Z', clip: { uri: '/videos/123', name: 'New video',
      link: 'https://vimeo.com/123', description: 'Video summary' } }] })
  })
  const app = harness({ FEED_VIMEO_CLIENT_ID: 'vimeo-app', FEED_VIMEO_CLIENT_SECRET: 'fixture' })
  const state = 'vimeo.' + 'V'.repeat(43)
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'code' } })).status, 200)
  const response = await app.request(state, 'read', { fields: { flow: 'F2' } })
  assert.deepEqual(await response.json(), { items: [{ id: '/videos/123', title: 'New video', url: 'https://vimeo.com/123',
    publishedAt: '2026-11-05T09:00:00Z', content: { text: 'Video summary', format: 'text' } }] })
})

test('uses followed Spotify artist IDs to collect recent releases and deduplicates collaborations', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const artistA = 'A'.repeat(22)
  const artistB = 'B'.repeat(22)
  const release = { id: 'N'.repeat(22), name: 'New album', album_type: 'album', artists: [{ name: 'First' }, { name: 'Second' }],
    release_date: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) }
  const albumRequests = []
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.pathname === '/api/token') return Response.json({ access_token: 'spotify-token' })
    assert.equal(init.headers.authorization, 'Bearer spotify-token')
    if (url.pathname === '/v1/me') return Response.json({ display_name: 'Owner' })
    if (url.pathname === '/v1/me/following') return Response.json({ artists: { items: [{ id: artistA }, { id: artistB }] } })
    albumRequests.push(url.pathname.split('/')[3])
    assert.equal(url.searchParams.get('include_groups'), 'album,single')
    assert.equal(url.searchParams.get('limit'), '10')
    return Response.json({ items: [release, { ...release, id: 'O'.repeat(22), name: 'Old album', release_date: '2000-01-01' }] })
  })
  const app = harness({ FEED_SPOTIFY_CLIENT_ID: 'spotify-app', FEED_SPOTIFY_CLIENT_SECRET: 'fixture' })
  const state = 'spotify.' + 'S'.repeat(43)
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'code' } })).status, 200)
  const response = await app.request(state, 'read', { fields: { flow: 'F2' } })
  assert.deepEqual(albumRequests, [artistA, artistB])
  assert.deepEqual(await response.json(), { items: [{ id: release.id, title: 'First, Second · New album', publishedAt: release.release_date,
    url: 'https://open.spotify.com/album/' + release.id }] })
})

test('relays a Mastodon callback once to the original Host proof', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const app = harness({})
  const state = 'mastodon.' + 'M'.repeat(43)
  assert.equal((await app.request(state, 'prepare', { proof: '' })).status, 400)
  assert.deepEqual(await (await app.request(state, 'prepare')).json(), { ok: true, proofRequired: true })
  assert.equal((await app.request(state, 'claim')).status, 202)
  const callback = await app.request(state, 'callback', { proof: '', query: { code: 'single-use-code' } })
  assert.equal(callback.status, 200)
  const html = await callback.text()
  assert.match(html, /data-outcome="pending"/)
  assert.equal(html.includes('single-use-code'), false)
  assert.equal((await app.request(state, 'claim', { proof: 'B'.repeat(43) })).status, 404)
  app.restart()
  assert.deepEqual(await (await app.request(state, 'claim')).json(), { code: 'single-use-code' })
  assert.equal((await app.request(state, 'claim')).status, 410)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'second-code' } })).status, 410)
})

test('registers and exchanges Stocktwits SDK OAuth, verifies tools/list, and reads with the rotated token', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const origin = 'https://mcp.stocktwits.com'
  const mcpCalls = []
  const grants = []
  const callback = 'https://auth.moonweaveai.org/oauth/feeds/callback'
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target instanceof Request ? target.url : target)
    assert.equal(url.origin, origin)
    assert.equal(init.redirect, 'manual')
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      return Response.json({ resource: origin + '/mcp', authorization_servers: [origin], scopes_supported: ['read', 'watch_lists'] })
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return Response.json({ issuer: origin, registration_endpoint: origin + '/register', authorization_endpoint: origin + '/authorize',
        token_endpoint: origin + '/token', scopes_supported: ['read', 'watch_lists'], response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'] })
    }
    if (url.pathname === '/register') {
      const registration = JSON.parse(init.body)
      assert.deepEqual(registration.redirect_uris, [callback])
      assert.equal(registration.scope, 'read')
      assert.equal(registration.token_endpoint_auth_method, 'none')
      return Response.json({ ...registration, client_id: 'stocktwits-app' }, { status: 201 })
    }
    if (url.pathname === '/token') {
      const fields = new URLSearchParams(init.body)
      assert.equal(fields.get('client_id'), 'stocktwits-app')
      assert.equal(fields.has('client_secret'), false)
      assert.equal(fields.get('resource'), origin + '/mcp')
      const grant = fields.get('grant_type')
      grants.push(grant)
      if (grant === 'authorization_code') {
        assert.equal(fields.get('code'), 'stocktwits-code')
        assert.ok(fields.get('code_verifier').length >= 43)
        return Response.json({ access_token: 'first-token', refresh_token: 'first-refresh', token_type: 'Bearer', expires_in: 10, scope: 'read' })
      }
      assert.equal(fields.get('refresh_token'), 'first-refresh')
      return Response.json({ access_token: 'second-token', token_type: 'Bearer', expires_in: 3600, scope: 'read' })
    }
    assert.equal(url.pathname, '/mcp')
    const request = target instanceof Request ? target : new Request(target, init)
    const token = request.headers.get('authorization')
    const { method, id, params } = await request.json()
    mcpCalls.push([token, method])
    const reply = result => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '1' } })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: [{ name: 'get_trending_symbols', inputSchema: { type: 'object' } }] })
    assert.equal(method, 'tools/call')
    assert.equal(token, 'Bearer second-token')
    assert.equal(params.name, 'get_trending_symbols')
    return reply({ content: [], structuredContent: { symbols: [{ symbol: 'SPY', title: 'SPDR S&P 500 ETF' }] } })
  })
  const app = harness({})
  const state = 'stocktwits.' + 'S'.repeat(43)
  assert.equal((await app.request(state, 'start', { proof: '' })).status, 400)
  const start = await app.request(state, 'start')
  assert.equal(start.status, 200)
  const view = await start.json()
  const url = new URL(view.url)
  assert.equal(url.searchParams.get('client_id'), 'stocktwits-app')
  assert.equal(url.searchParams.get('state'), state)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('scope'), 'read')
  assert.equal(view.proofRequired, true)
  assert.equal((await app.request(state, 'status')).status, 202)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'stocktwits-code' } })).status, 200)
  assert.ok(mcpCalls.some(([token, method]) => token === 'Bearer first-token' && method === 'tools/list'))
  assert.ok(mcpCalls.every(([, method]) => method !== 'tools/call'))
  app.restart()
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: 'Stocktwits' })
  const read = await app.request(state, 'read', { fields: { flow: 'F4' } })
  assert.deepEqual(await read.json(), { items: [{ id: 'SPY', title: 'SPDR S&P 500 ETF', url: 'https://stocktwits.com/symbol/SPY' }] })
  assert.deepEqual(grants, ['authorization_code', 'refresh_token'])
  assert.equal((await app.request(state, 'disconnect')).status, 204)
})

test('Blockworks browser OAuth opens only the selected author’s exact entitled report', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const origin = 'https://mcp.blockworks.com'
  const intel = 'https://app.blockworks.com'
  const id = '6a913939-3161-4497-bd0b-0331d5c19822'
  const author = 'carlos-gonzalez-campo'
  const slug = 'etherfi-banking-on-growth'
  const title = 'EtherFi: Banking on Growth'
  const article = intel + '/report/' + slug
  let resultId = id
  let reportBody = 'Entitled Markdown.'
  let toolCalls = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target instanceof Request ? target.url : target)
    assert.equal(init.redirect, 'manual')
    if (url.origin === intel) {
      assert.equal(url.pathname, '/api/research/articles/' + slug)
      assert.equal(new Headers(init.headers).has('authorization'), false)
      return Response.json({ id, canonicalUrl: article, authors: [{ slug: author }] })
    }
    assert.equal(url.origin, origin)
    if (url.pathname === '/.well-known/oauth-protected-resource') {
      return Response.json({ resource: origin, authorization_servers: [origin] })
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return Response.json({ issuer: origin, registration_endpoint: origin + '/oauth/register', authorization_endpoint: origin + '/oauth/authorize',
        token_endpoint: origin + '/oauth/token', response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'] })
    }
    if (url.pathname === '/oauth/register') {
      const registration = JSON.parse(init.body)
      assert.equal(registration.token_endpoint_auth_method, 'none')
      assert.equal(registration.scope, undefined)
      return Response.json({ ...registration, client_id: 'blockworks-fixture' }, { status: 201 })
    }
    if (url.pathname === '/oauth/token') {
      const fields = new URLSearchParams(init.body)
      assert.equal(fields.get('code'), 'blockworks-code')
      assert.equal(fields.get('client_id'), 'blockworks-fixture')
      assert.equal(fields.get('resource'), origin)
      assert.ok(fields.get('code_verifier').length >= 43)
      assert.equal(fields.has('client_secret'), false)
      return Response.json({ access_token: 'report-token', token_type: 'Bearer', expires_in: 3600 })
    }
    assert.equal(url.pathname, '/mcp')
    assert.equal(target.headers.get('authorization'), 'Bearer report-token')
    const { method, id: requestId, params } = await target.json()
    const reply = result => Response.json({ jsonrpc: '2.0', id: requestId, result })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '1' } })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: [{ name: 'tabular_data',
      inputSchema: { type: 'object', required: ['model', 'filters', 'selections', 'page', 'pageSize'] } }] })
    assert.equal(method, 'tools/call')
    toolCalls++
    assert.deepEqual(params, { name: 'tabular_data', arguments: { model: 'research-reports',
      selections: ['reportID', 'slug', 'title', 'content'], filters: [{ field: 'reportID', operator: 'Eq', values: [id] }],
      page: 1, pageSize: 1 } })
    return reply({ content: [], structuredContent: { model: 'research-reports', page: 1, totalRows: 1,
      rows: [{ reportID: resultId, slug, title, content: reportBody }] } })
  })
  const app = harness({})
  const state = 'blockworks.' + 'B'.repeat(43)
  const detail = (resource = author, proof = PROOF) => app.request(state, 'detail', { proof, fields: { source: 'blockworks', resource, id } })
  const start = await app.request(state, 'start')
  assert.equal(start.status, 200)
  const authorization = new URL((await start.json()).url)
  assert.equal(authorization.origin + authorization.pathname, origin + '/oauth/authorize')
  assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(authorization.searchParams.has('scope'), false)
  const callback = iss => app.request(state, 'callback', { proof: '', query: { code: 'blockworks-code', ...(iss && { iss }) } })
  assert.equal((await callback('https://other.example')).status, 400)
  assert.equal((await callback()).status, 200)
  assert.equal((await detail(author, 'Z'.repeat(43))).status, 404)
  assert.equal((await app.request(state, 'read', { fields: { flow: 'F5', resource: author } })).status, 400)
  assert.equal(toolCalls, 0)
  assert.deepEqual(await (await detail()).json(), { items: [{ id, title, url: article, content: { format: 'text', text: reportBody } }] })
  assert.equal((await detail('different-author')).status, 502)
  resultId = '7a913939-3161-4497-bd0b-0331d5c19822'
  assert.equal((await detail()).status, 502)
  resultId = id
  reportBody = null
  assert.equal((await detail()).status, 403)
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal((await detail()).status, 410)
})

test('native project operations require the same connected issuer and proof as feed reads', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.origin, 'https://api.linear.app')
    if (url.pathname === '/oauth/token') return Response.json({ access_token: 'existing-read-scope-token', scope: 'read' })
    assert.equal(init.headers.authorization, 'Bearer existing-read-scope-token')
    const { query, variables } = JSON.parse(init.body)
    if (query.includes('viewer')) return Response.json({ data: { viewer: { id, name: 'Owner' } } })
    const issue = { id, identifier: 'ENG-1', title: 'Issue result', url: 'https://linear.app/team/issue/ENG-1/issue-result' }
    if (query.includes('searchIssues')) {
      assert.deepEqual(variables, { term: 'rendering' })
      return Response.json({ data: { searchIssues: { nodes: [issue] } } })
    }
    assert.deepEqual(variables, { id })
    return Response.json({ data: { issue: { ...issue, description: 'Native issue body' } } })
  })
  const app = harness({ FEED_LINEAR_CLIENT_ID: 'linear-app', FEED_LINEAR_CLIENT_SECRET: 'fixture' })
  const state = 'linear.' + 'L'.repeat(43)
  const fields = { query: 'rendering' }
  assert.equal((await app.request(state, 'search', { fields })).status, 410)
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'fixture-code' } })).status, 200)
  assert.equal((await app.request(state, 'search', { proof: 'X'.repeat(43), fields })).status, 404)
  const search = await app.request(state, 'search', { fields })
  const [hit] = (await search.json()).items
  assert.equal(hit.id, 'issue:' + id)
  assert.equal(hit.content, undefined)
  const detail = await app.request(state, 'detail', { fields: { id: hit.id } })
  assert.deepEqual((await detail.json()).items[0].content, { text: 'Native issue body', format: 'text' })
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal((await app.request(state, 'detail', { fields: { id: hit.id } })).status, 410)
})

const WORKSPACE_TEAM = 'aaaaaaaa-1234-5678-9876-aaaaaaaaaaaa'
const WORKSPACE_AUTHOR = 'bbbbbbbb-1234-5678-9876-bbbbbbbbbbbb'
const WORKSPACE_CHANNEL = '19:abcdefgh1234@thread.tacv2'
const WORKSPACE_TIME = '2026-11-01T13:14:00Z'
const WORKSPACE_FILE = 'driveFile12345'

test('dispatches every Google, Slack, Teams and Exchange read for legacy and explicit selectors', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const states = Object.fromEntries(['google', 'slack', 'microsoft'].map(provider => [provider, provider + '.' + 'W'.repeat(43)]))
  const proof = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PROOF))))
  const sessions = new Map(Object.entries(states).map(([provider, state]) => [
    'session:' + state, { kind: 'session', token: provider + '-grant', account: 'Owner', proof },
  ]))
  const app = harness({}, sessions)
  let calls = 0
  let deny = false
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    calls++
    const url = new URL(target)
    assert.equal(init.redirect, 'manual')
    if (url.origin === 'https://slack.com') {
      assert.equal(init.headers.authorization, 'Bearer slack-grant')
      if (deny) return Response.json({ ok: false, error: 'missing_scope' })
      assert.equal(url.searchParams.get('channel'), 'C123456789')
      if (url.pathname.endsWith('/conversations.history')) {
        return Response.json({ ok: true, messages: [{ ts: '1793538840.000000', reply_count: 1, user: 'U999999999', text: 'Channel announcement' }] })
      }
      assert.equal(url.pathname, '/api/conversations.replies')
      assert.equal(url.searchParams.get('ts'), '1793538840.000000')
      return Response.json({ ok: true, messages: [{ ts: '1793538841.000000', user: 'U123456789', text: 'Author reply' }] })
    }
    if (url.origin === 'https://graph.microsoft.com') {
      assert.equal(init.headers.authorization, 'Bearer microsoft-grant')
      if (deny) return new Response(null, { status: 403 })
      if (url.pathname.startsWith('/v1.0/teams/')) {
        assert.equal(url.pathname, `/v1.0/teams/${WORKSPACE_TEAM}/channels/${encodeURIComponent(WORKSPACE_CHANNEL)}/messages`)
        assert.equal(url.searchParams.get('$expand'), 'replies')
        return Response.json({ value: [{ id: 'team-post', subject: 'Channel post', replies: [{
          id: 'team-reply', from: { user: { id: WORKSPACE_AUTHOR } }, body: { content: 'Teams reply', contentType: 'text' },
        }] }] })
      }
      assert.equal(url.pathname, '/v1.0/me/messages')
      assert.equal(init.headers.prefer, 'IdType="ImmutableId"')
      const filter = url.searchParams.get('$filter')
      assert.ok(["from/emailAddress/address eq 'author@example.com'", "flag/flagStatus eq 'flagged'"].includes(filter))
      return Response.json({ value: [
        { id: 'mine', subject: 'Exact message', from: { emailAddress: { address: 'Author@example.com' } }, flag: { flagStatus: 'flagged' } },
        { id: 'other', subject: 'Other message', from: { emailAddress: { address: 'other@example.com' } }, flag: { flagStatus: 'complete' } },
      ] })
    }
    assert.equal(init.headers.authorization, 'Bearer google-grant')
    if (deny) return new Response(null, { status: 403 })
    if (url.origin === 'https://driveactivity.googleapis.com') {
      assert.equal(url.pathname, '/v2/activity:query')
      assert.equal(init.method, 'POST')
      const query = JSON.parse(init.body)
      assert.equal(query.itemName ?? query.ancestorName, 'items/' + WORKSPACE_FILE)
      return Response.json({ activities: [{
        primaryActionDetail: { edit: {} }, timeRange: { endTime: WORKSPACE_TIME },
        targets: [{ driveItem: { name: 'items/' + WORKSPACE_FILE, title: 'Edited file' } }],
      }] })
    }
    assert.equal(url.origin, 'https://www.googleapis.com')
    if (url.pathname === '/drive/v3/files') {
      assert.equal(url.searchParams.get('q'), 'trashed = false and starred = true')
      assert.doesNotMatch(url.searchParams.get('fields'), /viewedByMeTime|modifiedTime/)
      return Response.json({ files: [{ id: WORKSPACE_FILE, name: 'Starred file', description: 'Metadata', modifiedTime: WORKSPACE_TIME }] })
    }
    if (url.pathname === '/calendar/v3/users/me/calendarList') {
      return Response.json({ items: [{ id: 'my@example.com', primary: true }, { id: 'unchecked@example.com' }] })
    }
    assert.equal(url.pathname, '/calendar/v3/calendars/my%40example.com/events')
    assert.equal(url.searchParams.get('orderBy'), 'updated')
    return Response.json({ items: [{ id: 'meeting1', summary: 'Updated meeting', updated: WORKSPACE_TIME }] })
  })
  const rows = [
    ['google', 'google-calendar', 'F2', undefined, ['calendar:my%40example.com:meeting1']],
    ['google', 'google-drive', 'F2', WORKSPACE_FILE, [`drive-activity:${WORKSPACE_FILE}:${WORKSPACE_TIME}:edit`]],
    ['google', 'google-drive', 'F5', WORKSPACE_FILE, [`drive-activity:${WORKSPACE_FILE}:${WORKSPACE_TIME}:edit`]],
    ['google', 'google-drive', 'F5', WORKSPACE_FILE + '/folder', [`drive-activity:${WORKSPACE_FILE}:${WORKSPACE_TIME}:edit`]],
    ['google', 'google-drive', 'F6', undefined, [WORKSPACE_FILE]],
    ['slack', 'slack', 'F2', 'C123456789', ['1793538841.000000', '1793538840.000000']],
    ['slack', 'slack', 'F3', 'C123456789', ['1793538841.000000', '1793538840.000000']],
    ['slack', 'slack', 'F5', 'C123456789/U123456789', ['1793538841.000000']],
    ['microsoft', 'teams', 'F2', WORKSPACE_TEAM + '/' + WORKSPACE_CHANNEL, ['team-post', 'team-reply']],
    ['microsoft', 'teams', 'F3', WORKSPACE_TEAM + '/' + WORKSPACE_CHANNEL, ['team-post', 'team-reply']],
    ['microsoft', 'teams', 'F5', WORKSPACE_TEAM + '/' + WORKSPACE_CHANNEL + '/' + WORKSPACE_AUTHOR, ['team-reply']],
    ['microsoft', 'exchange', 'F2', 'author@example.com', ['exchange:mine']],
    ['microsoft', 'exchange', 'F5', 'author@example.com', ['exchange:mine']],
    ['microsoft', 'exchange', 'F6', undefined, ['exchange:mine']],
  ]
  for (const [provider, source, flow, resource, expectedIds] of rows) {
    const request = fields => app.request(states[provider], 'read', { fields: { flow, resource, ...fields } })
    const read = await request({ source })
    assert.equal(read.status, 200, `${source} ${flow} selected`)
    const items = (await read.json()).items
    assert.deepEqual(items.map(item => item.id), expectedIds)
    const legacy = await request({})
    if (flow === 'F2' && source !== 'google-calendar') assert.equal(legacy.status, 400)
    else assert.deepEqual((await legacy.json()).items, items)
    if (source === 'google-drive' && flow === 'F6') {
      assert.equal(items[0].publishedAt, undefined)
      assert.equal(items[0].content, undefined)
      assert.equal(items[0].summary, 'Metadata')
    }
    const before = calls
    assert.equal((await request({ source: source === 'teams' ? 'exchange' : 'teams' })).status, 400)
    assert.equal(calls, before)
    deny = true
    assert.equal((await request({ source })).status, 403, `${source} ${flow} permissions`)
    deny = false
  }
  const before = calls
  assert.equal((await app.request(states.microsoft, 'read', { proof: 'X'.repeat(43), fields: { flow: 'F6' } })).status, 404)
  assert.equal((await app.request(states.microsoft, 'read', { fields: { flow: 'F5', resource: 'author@example.com/other' } })).status, 400)
  for (const [provider, source] of [['slack', 'slack'], ['microsoft', 'teams'], ['microsoft', 'exchange'], ['google', 'google-drive']]) {
    assert.equal((await app.request(states[provider], 'read', { fields: { flow: 'F2', source } })).status, 400)
  }
  assert.equal((await app.request(states.google, 'read', { fields: { flow: 'F6', resource: WORKSPACE_FILE } })).status, 400)
  assert.equal(calls, before)
})

test('dispatches restored regular Jira, Linear and Asana feeds through connected sessions', async (t) => {
  const states = Object.fromEntries(['jira', 'linear', 'asana'].map(provider => [provider, provider + '.' + 'P'.repeat(43)]))
  const sessions = new Map(Object.entries(states).map(([provider, state]) => [
    'session:' + state, { kind: 'session', token: provider + '-grant', account: 'Owner' },
  ]))
  const app = harness({}, sessions)
  let deny = false
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (deny) return new Response(null, { status: 403 })
    if (url.origin === 'https://api.atlassian.com') {
      assert.equal(init.headers.authorization, 'Bearer jira-grant')
      if (url.pathname === '/oauth/token/accessible-resources') {
        return Response.json([{ id: WORKSPACE_TEAM, url: 'https://acme.atlassian.net', scopes: ['read:jira-work'] }])
      }
      if (url.pathname.endsWith('/search/jql')) {
        const jql = url.searchParams.get('jql')
        assert.ok(['watcher = currentUser() ORDER BY updated DESC', 'project = "ABC" ORDER BY updated DESC'].includes(jql))
        return Response.json({ issues: [{ id: '123', key: 'ABC-1', fields: { summary: 'Jira issue', project: { key: 'ABC' } } }] })
      }
      assert.ok(url.pathname.endsWith('/issue/123/changelog'))
      return Response.json({ total: 1, values: [{ id: '124', author: { accountId: 'abcd1234' }, items: [] }] })
    }
    if (url.origin === 'https://api.linear.app') {
      assert.equal(init.headers.authorization, 'Bearer linear-grant')
      const { query } = JSON.parse(init.body)
      const field = query.includes('FeedComments') ? 'comments' : query.includes('FeedUpdates') ? 'projectUpdates' : 'issues'
      const row = field === 'issues'
        ? { id: WORKSPACE_TEAM, identifier: 'ABC-1', title: 'Linear issue' }
        : { id: field, body: 'Linear activity', user: { id: WORKSPACE_AUTHOR } }
      return Response.json({ data: { [field]: { nodes: [row], pageInfo: { hasNextPage: false } } } })
    }
    assert.equal(url.origin, 'https://app.asana.com')
    assert.equal(init.headers.authorization, 'Bearer asana-grant')
    const task = { gid: '123', name: 'Asana task' }
    if (url.pathname.endsWith('/tasks/123')) return Response.json({ data: task })
    if (url.pathname.endsWith('/stories')) return Response.json({ data: [{ gid: '124', text: 'Asana story', created_by: { gid: '456' } }] })
    return Response.json({ data: [task] })
  })
  for (const [provider, flow, resource, ids] of [
    ['jira', 'F2', undefined, ['ABC-1']], ['jira', 'F3', 'ABC', ['ABC-1']], ['jira', 'F5', 'ABC/abcd1234', ['change:123:124']],
    ['linear', 'F2', undefined, ['issue:' + WORKSPACE_TEAM, 'comment:comments']],
    ['linear', 'F3', WORKSPACE_TEAM, ['issue:' + WORKSPACE_TEAM, 'comment:comments']],
    ['linear', 'F5', WORKSPACE_TEAM + '/' + WORKSPACE_AUTHOR, ['comment:comments', 'update:projectUpdates']],
    ['asana', 'F2', '987', ['task:123', 'story:124']], ['asana', 'F3', '987', ['task:123', 'story:124']],
    ['asana', 'F5', '123/456', ['story:124']],
  ]) {
    const read = () => app.request(states[provider], 'read', { fields: { flow, resource } })
    const response = await read()
    assert.equal(response.status, 200, `${provider} ${flow}`)
    assert.deepEqual((await response.json()).items.map(item => item.id), ids)
    deny = true
    assert.equal((await read()).status, 403, `${provider} ${flow} permissions`)
    deny = false
  }
})

test('native workspace operations use exact source and retained IDs with their existing token', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const ids = {
    'google-calendar': 'calendar:my%40example.com:meeting1', 'google-drive': WORKSPACE_FILE,
    exchange: 'exchange:message+20=', notion: WORKSPACE_TEAM,
    zoho: 'zoho:2560636000000008002:9000000002014:1709876190693100009',
  }
  const states = Object.fromEntries(['google', 'microsoft', 'notion', 'zoho'].map(provider => [provider, provider + '.' + 'N'.repeat(43)]))
  const proof = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PROOF))))
  const app = harness({}, new Map(Object.entries(states).map(([provider, state]) => [
    'session:' + state, { kind: 'session', token: provider + '-grant', account: 'Owner', proof },
  ])))
  let calls = 0
  let deny = false
  const richText = plain_text => ({ plain_text })
  const page = { object: 'page', id: WORKSPACE_TEAM, properties: { title: { type: 'title', title: [richText('Shared page')] } } }
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    calls++
    assert.equal(init.redirect, 'manual')
    if (deny) return new Response(null, { status: 403 })
    if (url.origin === 'https://www.googleapis.com') {
      assert.equal(init.headers.authorization, 'Bearer google-grant')
      if (url.pathname.startsWith('/drive/')) {
        if (url.pathname === '/drive/v3/files') {
          assert.equal(url.searchParams.get('q'), "trashed = false and name contains 'owner\\'s file'")
        } else {
          assert.equal(url.pathname, '/drive/v3/files/' + WORKSPACE_FILE)
          assert.equal(url.searchParams.has('alt'), false)
        }
        const file = { id: WORKSPACE_FILE, name: 'Owned file', description: 'Drive metadata description' }
        return Response.json(url.pathname.endsWith('/files') ? { files: [file] } : file)
      }
      if (url.pathname === '/calendar/v3/users/me/calendarList') return Response.json({ items: [{ id: 'my@example.com', primary: true }] })
      const event = { id: 'meeting1', summary: 'Calendar event', description: '<p>Calendar detail</p>' }
      if (url.pathname.endsWith('/events')) {
        assert.equal(url.searchParams.get('q'), 'meeting notes')
        assert.doesNotMatch(url.searchParams.get('fields'), /description/)
        return Response.json({ items: [event] })
      }
      assert.equal(url.pathname, '/calendar/v3/calendars/my%40example.com/events/meeting1')
      return Response.json(event)
    }
    if (url.origin === 'https://graph.microsoft.com') {
      assert.equal(init.headers.authorization, 'Bearer microsoft-grant')
      assert.equal(init.headers.prefer, 'IdType="ImmutableId"')
      const mail = { id: 'message+20=', subject: 'Mail subject', bodyPreview: 'Preview' }
      if (url.pathname === '/v1.0/me/messages') {
        assert.equal(url.searchParams.get('$search'), '"mail phrase"')
        return Response.json({ value: [mail] })
      }
      assert.equal(url.pathname, '/v1.0/me/messages/message%2B20%3D')
      return Response.json({ ...mail, body: { contentType: 'text', content: 'Message body' } })
    }
    if (url.origin === 'https://api.notion.com') {
      assert.equal(init.headers.authorization, 'Bearer notion-grant')
      assert.equal(init.headers['notion-version'], '2025-09-03')
      if (url.pathname === '/v1/search') {
        const request = JSON.parse(init.body)
        assert.deepEqual(request.filter, { property: 'object', value: 'page' })
        assert.equal(request.query, 'shared')
        return Response.json({ results: [page] })
      }
      if (url.pathname === '/v1/pages/' + WORKSPACE_TEAM) return Response.json(page)
      if (url.pathname === '/v1/blocks/' + WORKSPACE_TEAM + '/children') {
        return Response.json({ results: [
          { id: WORKSPACE_AUTHOR, type: 'paragraph', paragraph: { rich_text: [richText('Page body')] }, has_children: true },
          { type: 'child_page', child_page: { title: 'Linked child' }, has_children: true },
          { type: 'image', image: {}, has_children: false },
        ], has_more: false })
      }
      assert.equal(url.pathname, '/v1/blocks/' + WORKSPACE_AUTHOR + '/children')
      return Response.json({ results: [{ type: 'paragraph', paragraph: { rich_text: [richText('Nested paragraph')] } }], has_more: false })
    }
    assert.equal(url.origin, 'https://mail.zoho.com')
    assert.equal(init.headers.authorization, 'Zoho-oauthtoken zoho-grant')
    if (url.pathname === '/api/accounts') return new Response('{"status":{"code":200},"data":[{"accountId":2560636000000084002,"type":"IMAP_ACCOUNT"},{"accountId":2560636000000008002,"type":"ZOHO_ACCOUNT"}]}')
    if (url.pathname.endsWith('/messages/search')) {
      assert.equal(url.searchParams.get('searchKey'), 'entire:"read this"')
      return new Response('{"status":{"code":200},"data":[{"folderId":9000000002014,"messageId":1709876190693100009,"subject":"Zoho mail"}]}')
    }
    assert.equal(url.pathname, '/api/accounts/2560636000000008002/folders/9000000002014/messages/1709876190693100009/content')
    assert.equal(url.searchParams.get('includeBlockContent'), 'true')
    return new Response('{"status":{"code":200},"data":{"messageId":1709876190693100009,"content":"<p>Zoho body</p>"}}')
  })
  for (const [provider, source, query, body] of [
    ['google', 'google-calendar', 'meeting notes', { text: '<p>Calendar detail</p>', format: 'html' }],
    ['google', 'google-drive', "owner's file", undefined],
    ['microsoft', 'exchange', 'mail phrase', { text: 'Message body', format: 'text' }],
    ['notion', 'notion', 'shared', { text: 'Page body\nNested paragraph\nLinked child', format: 'text', truncated: true }],
    ['zoho', 'zoho', 'read this', { text: '<p>Zoho body</p>', format: 'html' }],
  ]) {
    const request = (operation, fields, proof) => app.request(states[provider], operation, { fields, ...(proof && { proof }) })
    const id = ids[source]
    const found = await request('search', { source, query })
    assert.equal(found.status, 200, source + ' search')
    const [hit] = (await found.json()).items
    assert.equal(hit.id, id)
    assert.equal(hit.content, undefined)
    const opened = await request('detail', { source, id })
    assert.equal(opened.status, 200, source + ' detail')
    const [detail] = (await opened.json()).items
    assert.equal(detail.id, id)
    assert.deepEqual(detail.content, body)
    if (source === 'google-drive') assert.equal(detail.summary, 'Drive metadata description')
    const before = calls
    assert.equal((await request('search', { query })).status, 400)
    assert.equal((await request('search', { source: 'teams', query })).status, 400)
    assert.equal((await request('detail', { source, id }, 'X'.repeat(43))).status, 404)
    assert.equal(calls, before)
    deny = true
    assert.equal((await request('search', { source, query })).status, 403)
    assert.equal((await request('detail', { source, id })).status, 403)
    deny = false
  }
})

test('reads selected Notion rows and a Zoho newsletter sender without exposing other mailboxes or flags', async (t) => {
  const notion = 'notion.' + 'Q'.repeat(43)
  const zoho = 'zoho.' + 'Q'.repeat(43)
  const app = harness({}, new Map([notion, zoho].map(state => [
    'session:' + state, { kind: 'session', token: 'existing', account: 'Owner' },
  ])))
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    calls++
    if (url.origin === 'https://api.notion.com') {
      if (url.pathname === '/v1/data_sources/' + WORKSPACE_TEAM + '/query') return new Response(null, { status: 404 })
      if (url.pathname === '/v1/databases/' + WORKSPACE_TEAM) return Response.json({ data_sources: [{ id: WORKSPACE_AUTHOR }] })
      assert.equal(url.pathname, '/v1/data_sources/' + WORKSPACE_AUTHOR + '/query')
      assert.deepEqual(JSON.parse(init.body).sorts, [{ timestamp: 'last_edited_time', direction: 'descending' }])
      return Response.json({ results: [{ id: WORKSPACE_AUTHOR, object: 'page' }] })
    }
    assert.equal(url.origin, 'https://mail.zoho.com')
    assert.equal(init.headers.authorization, 'Zoho-oauthtoken existing')
    if (url.pathname === '/api/accounts') return Response.json({ status: { code: 200 }, data: [
      { type: 'IMAP_ACCOUNT', accountId: '999' }, { type: 'ZOHO_ACCOUNT', accountId: '123', enabled: true },
    ] })
    const expected = { folderId: '321', messageId: '987', fromAddress: 'News@example.com', flagid: 'info' }
    const other = { folderId: '321', messageId: '988', fromAddress: 'Fake-news@example.com', flagid: 'flag_not_set' }
    if (url.pathname.endsWith('/messages/search')) {
      assert.equal(url.pathname, '/api/accounts/123/messages/search')
      assert.equal(url.searchParams.get('searchKey'), 'sender:news@example.com')
    } else {
      assert.equal(url.pathname, '/api/accounts/123/messages/view')
      assert.equal(url.searchParams.get('flaggedMails'), 'true')
    }
    return Response.json({ status: { code: 200 }, data: [expected, other] })
  })
  for (const flow of ['F2', 'F5']) {
    const response = await app.request(notion, 'read', { fields: { flow, resource: WORKSPACE_TEAM } })
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json()).items.map(item => item.id), [WORKSPACE_AUTHOR])
  }
  for (const flow of ['F2', 'F5', 'F6']) {
    const response = await app.request(zoho, 'read', { fields: { flow, ...(flow !== 'F6' && { resource: 'news@example.com' }) } })
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json()).items.map(item => item.id), ['zoho:123:321:987'])
  }
  const before = calls
  assert.equal((await app.request(zoho, 'read', { fields: { flow: 'F2' } })).status, 400)
  assert.equal((await app.request(notion, 'read', { fields: { flow: 'F2' } })).status, 400)
  assert.equal(calls, before)
  assert.equal((await app.request(zoho, 'detail', { fields: { source: 'zoho', id: 'zoho:999:321:987' } })).status, 404)
  assert.equal(calls, before + 1)
})

test('Roboflow uses a read-only PKCE grant, validates the issuer and tool, refreshes, searches and revokes', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const issuer = 'https://app.roboflow.com'
  const resource = 'https://mcp.roboflow.com/mcp'
  const allowed = ['project:read', 'project:update', 'openid', 'profile', 'email']
  const grants = []
  let calls = 0
  let versionCalls = 0
  let revoked = false
  let grantedScope = 'project:read openid'
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target instanceof Request ? target.url : target)
    assert.equal(init.redirect, 'manual')
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      return Response.json({ resource, authorization_servers: [issuer], scopes_supported: allowed })
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return Response.json({
        issuer, authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
        registration_endpoint: issuer + '/oauth/register', revocation_endpoint: issuer + '/oauth/revoke',
        scopes_supported: allowed, response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
      })
    }
    if (url.pathname === '/oauth/register') {
      const client = JSON.parse(init.body)
      assert.equal(client.scope, 'project:read')
      assert.equal(client.token_endpoint_auth_method, 'none')
      return Response.json({ ...client, client_id: 'fixture-client', scope: 'project:read openid profile email' }, { status: 201 })
    }
    if (url.pathname === '/oauth/token') {
      const fields = new URLSearchParams(init.body)
      assert.equal(fields.get('client_id'), 'fixture-client')
      assert.equal(fields.get('resource'), resource)
      assert.equal(fields.has('client_secret'), false)
      const grant = fields.get('grant_type')
      grants.push(grant)
      if (grant === 'authorization_code') {
        assert.ok(fields.get('code_verifier').length >= 43)
        return Response.json({ access_token: 'initial', refresh_token: 'refresh', expires_in: 10, token_type: 'Bearer', scope: grantedScope })
      }
      assert.equal(fields.get('refresh_token'), 'refresh')
      return Response.json({ access_token: 'fresh', expires_in: 3600, token_type: 'Bearer' })
    }
    if (url.pathname === '/oauth/revoke') {
      assert.equal(new URLSearchParams(init.body).get('token'), 'refresh')
      assert.equal(new URLSearchParams(init.body).get('client_id'), 'fixture-client')
      revoked = true
      return new Response(null, { status: 200 })
    }
    assert.equal(url.href, resource)
    const request = target instanceof Request ? target : new Request(target, init)
    const { method, id, params } = await request.json()
    const reply = result => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: [{
      name: 'universe_search', annotations: { readOnlyHint: true, destructiveHint: false },
      inputSchema: { type: 'object', additionalProperties: false, required: ['query'],
        properties: { query: { type: 'string' }, limit: { type: 'integer' } } },
      outputSchema: { type: 'object', additionalProperties: true },
    }, {
      name: 'projects_get', annotations: { readOnlyHint: true, destructiveHint: false },
      inputSchema: { type: 'object', additionalProperties: false, required: ['project_id'],
        properties: { project_id: { type: 'string' } } },
    }] })
    assert.equal(method, 'tools/call')
    assert.equal(request.headers.get('authorization'), 'Bearer fresh')
    if (params.name === 'projects_get') {
      assert.deepEqual(params.arguments, { project_id: 'example/hats' })
      versionCalls++
      return reply({ content: [], structuredContent: {
        project: { id: 'example/hats', name: 'Hard Hats', public: true },
        versions: [{ id: 'example/hats/2', created: 1793846400 }],
      } })
    }
    assert.equal(params.name, 'universe_search')
    assert.deepEqual(params.arguments, { query: 'hard hats', limit: 20 })
    calls++
    return reply({ content: [], structuredContent: { results: [
      { name: 'Hard Hats', url: 'https://universe.roboflow.com/example/hats', description: 'Public dataset' },
    ] } })
  })
  const app = harness({})
  const state = 'roboflow.' + 'R'.repeat(43)
  const search = proof => app.request(state, 'search', { proof, fields: { source: 'roboflow', query: 'hard hats' } })
  const started = await app.request(state, 'start')
  assert.equal(started.status, 200)
  const auth = new URL((await started.json()).url)
  assert.equal(auth.origin + auth.pathname, issuer + '/oauth/authorize')
  assert.equal(auth.searchParams.get('scope'), 'project:read')
  assert.equal(auth.searchParams.get('resource'), resource)
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  assert.equal((await search('X'.repeat(43))).status, 404)
  const callback = iss => app.request(state, 'callback', { proof: '', query: { iss, code: 'code' } })
  assert.equal((await callback('https://wrong.example')).status, 400)
  assert.equal(grants.length, 0)
  assert.equal((await callback(issuer)).status, 200)
  assert.equal(calls, 0)
  assert.equal((await app.request(state, 'detail', { fields: { source: 'roboflow', id: '/example/hats' } })).status, 400)
  assert.equal((await app.request(state, 'status')).status, 200)
  assert.deepEqual(await (await search(PROOF)).json(), { items: [{
    id: '/example/hats', title: 'Hard Hats', url: 'https://universe.roboflow.com/example/hats', summary: 'Public dataset',
  }] })
  const read = (flow, resource) => app.request(state, 'read', { fields: { flow, resource } })
  assert.equal((await read('F2', 'example')).status, 400)
  assert.equal((await read('F2', 'https://universe.roboflow.com/example/hats/dataset/2')).status, 400)
  assert.equal(versionCalls, 0)
  const expected = { items: [{
    id: 'example/hats/2', title: 'Hard Hats · Version 2', summary: 'Roboflow · selected project dataset version',
    url: 'https://universe.roboflow.com/example/hats/dataset/2', publishedAt: '2026-11-05T02:40:00.000Z',
  }] }
  assert.deepEqual(await (await read('F2', 'https://universe.roboflow.com/example/hats')).json(), expected)
  assert.deepEqual(await (await read('F5', 'example/hats')).json(), expected)
  assert.equal(versionCalls, 2)
  assert.deepEqual(grants, ['authorization_code', 'refresh_token'])
  assert.equal(calls, 1)
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal(revoked, true)
  assert.equal((await search(PROOF)).status, 410)
  const broader = 'roboflow.' + 'B'.repeat(43)
  grantedScope = 'project:read project:update'
  assert.equal((await app.request(broader, 'start')).status, 200)
  assert.equal((await app.request(broader, 'callback', { proof: '', query: { iss: issuer, code: 'broader-code' } })).status, 403)
  assert.equal((await app.request(broader, 'status')).status, 403)
  assert.equal(calls, 1)
})

test('Calendar F6 reads completed events for the exact authorized calendar, including all-day events', async (t) => {
  const state = 'google.' + 'K'.repeat(43)
  const calendar = 'my@example.com'
  const app = harness({}, new Map([['session:' + state, { kind: 'session', account: 'Owner', token: 'fixture' }]]))
  let events = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.origin, 'https://www.googleapis.com')
    assert.equal(init.headers.authorization, 'Bearer fixture')
    if (url.pathname.endsWith('/calendarList/primary')) return Response.json({ id: calendar, primary: true, timeZone: 'UTC', accessRole: 'owner' })
    assert.equal(url.pathname, '/calendar/v3/calendars/my%40example.com/events')
    assert.equal(url.searchParams.get('singleEvents'), 'true')
    const now = Date.parse(url.searchParams.get('timeMax'))
    assert.equal(now - Date.parse(url.searchParams.get('timeMin')), 30 * 86400_000)
    assert.equal(url.searchParams.get('orderBy'), 'startTime')
    events++
    const date = offset => new Date(now + offset * 86400_000).toISOString()
    const when = offset => ({ dateTime: date(offset) })
    if (!url.searchParams.has('pageToken')) return Response.json({ nextPageToken: 'next', items: [
      { id: 'past', summary: 'Completed meeting', start: when(-3), end: when(-2), updated: date(0) },
      { id: 'ongoing', summary: 'Ongoing', start: when(-1), end: when(1) },
      { id: 'cancelled', status: 'cancelled', summary: 'Cancelled', start: when(-5), end: when(-4) },
    ] })
    assert.equal(url.searchParams.get('pageToken'), 'next')
    return Response.json({ items: [{ id: 'allday', summary: 'Past all-day', start: { date: date(-2).slice(0, 10) }, end: { date: date(-1).slice(0, 10) } }] })
  })
  const read = fields => app.request(state, 'read', { fields: { flow: 'F6', source: 'google-calendar', ...fields } })
  assert.equal((await read({ resource: '..' })).status, 400)
  assert.equal((await read({ resource: 'primary', source: 'google-drive' })).status, 400)
  const valid = await read({ resource: 'primary' })
  assert.equal(valid.status, 200)
  const { items } = await valid.json()
  assert.deepEqual(items.map(item => item.id), ['calendar:my%40example.com:allday', 'calendar:my%40example.com:past'])
  assert.equal(events, 2)
  assert.ok(Date.parse(items[1].publishedAt) <= Date.now() - 2 * 86400_000)
})

test('ClickUp uses public read-only consent and exact workspace, List, watcher and author filters', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const origin = 'https://mcp.clickup.com'
  const scope = ['read', 'write']
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target instanceof Request ? target.url : target)
    assert.equal(url.origin, origin)
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      return Response.json({ resource: origin + '/mcp', authorization_servers: [origin], scopes_supported: scope })
    }
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return Response.json({ issuer: origin, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: origin + '/oauth/token',
        registration_endpoint: origin + '/oauth/register', scopes_supported: scope, response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] })
    }
    if (url.pathname === '/oauth/register') {
      const body = JSON.parse(init.body)
      assert.equal(body.scope, 'read')
      assert.deepEqual(body.grant_types, ['authorization_code'])
      return Response.json({ client_id: 'public', ...body })
    }
    if (url.pathname === '/oauth/token') {
      const fields = new URLSearchParams(init.body)
      assert.equal(fields.get('grant_type'), 'authorization_code')
      assert.equal(fields.get('client_id'), 'public')
      assert.equal(fields.get('resource'), origin + '/mcp')
      return Response.json({ access_token: 'clickup-read', scope: 'read', token_type: 'Bearer', expires_in: 3600 })
    }
    assert.equal(url.pathname, '/mcp')
    const request = target instanceof Request ? target : new Request(target, init)
    assert.equal(request.headers.get('authorization'), 'Bearer clickup-read')
    const { id, method, params } = await request.json()
    const reply = result => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'clickup', version: '1' } })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') {
      const schema = properties => ({ type: 'object', properties: { workspace_id: { type: 'string' }, ...properties }, additionalProperties: false })
      const task = { task_id: { type: 'string' } }
      return reply({ tools: Object.entries({
        clickup_filter_tasks: { list_ids: { type: 'array', items: { type: 'string' } } },
        clickup_get_task: task, clickup_get_task_comments: task, clickup_get_user: {},
        clickup_create_task: {},
      }).map(([name, properties]) => ({ name, inputSchema: schema(properties) })) })
    }
    assert.equal(method, 'tools/call')
    assert.equal(params.arguments.workspace_id, '123')
    calls++
    const task = { id: 'task-a', name: 'A task', list: { id: '456' }, watchers: [{ id: 77 }] }
    let data
    if (params.name === 'clickup_filter_tasks') {
      assert.deepEqual(params.arguments.list_ids, ['456'])
      data = { tasks: [task, { id: 'task-b', name: 'B task', list: { id: '456' }, watchers: [{ id: 88 }] }] }
    } else if (params.name === 'clickup_get_user') {
      data = { user: { id: 77 } }
    } else {
      assert.equal(params.name, 'clickup_get_task_comments')
      data = { comments: [{ id: '1', user: { id: 77 }, comment_text: 'Owner comment' }, { id: '2', user: { id: 88 }, comment_text: 'Other comment' }] }
    }
    return reply({ content: [], structuredContent: data })
  })
  const app = harness({})
  const state = 'clickup.' + 'C'.repeat(43)
  const started = await app.request(state, 'start')
  assert.equal(started.status, 200)
  assert.equal(new URL((await started.json()).url).searchParams.get('scope'), 'read')
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'fixture-code', iss: origin } })).status, 200)
  assert.equal(calls, 0)
  const read = (flow, resource) => app.request(state, 'read', { fields: { flow, resource } })
  for (const [flow, resource, ids] of [
    ['F2', '123/456', ['task:task-a', 'comment:task-a:1', 'comment:task-a:2']],
    ['F3', '123/456', ['task:task-a', 'task:task-b', 'comment:task-a:1', 'comment:task-a:2', 'comment:task-b:1', 'comment:task-b:2']],
    ['F5', '123/task-a/77', ['comment:task-a:1']],
  ]) {
    const response = await read(flow, resource)
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json()).items.map(item => item.id), ids)
  }
  const before = calls
  assert.equal((await read('F5', '123/task-a')).status, 400)
  assert.equal(calls, before)
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal((await read('F2', '123/456')).status, 410)
})

test('reads the Bluesky Following timeline with its own permission and persisted PDS DPoP nonce', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const issuer = 'https://bsky.social'
  const pds = 'https://fixture.us-east.host.bsky.network'
  const audience = 'did:web:api.bsky.app#bsky_appview'
  const scope = 'atproto rpc:app.bsky.bookmark.getBookmarks?aud=did:web:api.bsky.app%23bsky_appview rpc:app.bsky.feed.getTimeline?aud=did:web:api.bsky.app%23bsky_appview'
  const did = 'did:plc:abcdefghijklmnopqrstuvwx'
  const post = {
    uri: `at://${did}/app.bsky.feed.post/3lsxu6up22s2n`,
    cid: 'bafyreidq5nnnwntoxvabrmzeh2xj4tmq6bbcx57uwx6jx56nyzri7kmsyy',
    author: { did, handle: 'following.bsky.social' },
    record: { $type: 'app.bsky.feed.post', text: 'A post from Following.', createdAt: '2026-11-05T09:00:00Z' },
    indexedAt: '2026-11-05T09:00:03Z',
  }
  const signing = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
  const key = await crypto.subtle.exportKey('jwk', signing.privateKey)
  const state = 'bluesky.' + 'T'.repeat(43)
  const legacyState = 'bluesky.' + 'L'.repeat(43)
  const legacy = new Map([['session:' + legacyState, { kind: 'session', token: 'old-token', extra: { pds, dpopPrivate: key } }]])
  const app = harness({ FEED_BLUESKY_PRIVATE_JWK: JSON.stringify(key) }, legacy)
  let reads = 0
  let refreshes = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.href === 'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=following.bsky.social') return Response.json({ did })
    if (url.href === 'https://plc.directory/' + did) {
      return Response.json({ service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: pds }] })
    }
    if (url.href === pds + '/.well-known/oauth-protected-resource') return Response.json({ authorization_servers: [issuer] })
    if (url.href === issuer + '/.well-known/oauth-authorization-server') {
      return Response.json({
        issuer, pushed_authorization_request_endpoint: issuer + '/oauth/par',
        authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
      })
    }
    const proof = JSON.parse(Buffer.from(init.headers.dpop.split('.')[1], 'base64url'))
    assert.equal(proof.htu, url.origin + url.pathname)
    assert.equal(proof.htm, init.method)
    if (url.href === issuer + '/oauth/par') {
      assert.equal(init.body.get('scope'), scope)
      assert.equal(init.body.get('code_challenge_method'), 'S256')
      assert.equal(init.body.get('login_hint'), 'following.bsky.social')
      return Response.json({ request_uri: 'urn:ietf:params:oauth:request_uri:fixture' }, { status: 201, headers: { 'dpop-nonce': 'par-nonce' } })
    }
    if (url.href === issuer + '/oauth/token') {
      if (init.body.get('grant_type') === 'authorization_code') {
        assert.equal(proof.nonce, 'par-nonce')
        assert.equal(init.body.get('code_verifier'), VERIFIER)
        return Response.json({ access_token: 'initial-token', token_type: 'DPoP', scope, sub: did,
          expires_in: 10, refresh_token: 'initial-refresh' }, { headers: { 'dpop-nonce': 'as-nonce' } })
      }
      assert.equal(proof.nonce, 'as-nonce')
      assert.equal(init.body.get('refresh_token'), 'initial-refresh')
      refreshes++
      return Response.json({ access_token: 'timeline-token', token_type: 'DPoP', scope, sub: did,
        expires_in: 3600, refresh_token: 'next-refresh' }, { headers: { 'dpop-nonce': 'as-nonce-2' } })
    }
    if (url.href === pds + '/xrpc/app.bsky.bookmark.getBookmarks?limit=30') {
      assert.equal(init.headers.authorization, 'DPoP old-token')
      return Response.json({ bookmarks: [] })
    }
    assert.equal(url.href, pds + '/xrpc/app.bsky.feed.getTimeline?limit=30')
    assert.equal(init.method, 'GET')
    assert.equal(init.redirect, 'manual')
    assert.equal(init.headers['atproto-proxy'], audience)
    assert.equal(init.headers.authorization, 'DPoP timeline-token')
    if (++reads === 1) {
      assert.equal(proof.nonce, undefined)
      return Response.json({ error: 'use_dpop_nonce' }, { status: 401, headers: { 'dpop-nonce': 'pds-nonce' } })
    }
    assert.equal(proof.nonce, 'pds-nonce')
    if (reads === 4) return Response.json({ recommendations: [] })
    if (reads === 5) return Response.json({}, { status: 429, headers: { 'retry-after': '42' } })
    return Response.json({ feed: [{ post }, { post: { ...post, author: { did: 'did:web:wrong.example' } } }] })
  })
  const start = await app.request(state, 'start', { fields: { handle: 'following.bsky.social', verifier: VERIFIER } })
  assert.equal(start.status, 200)
  assert.equal(new URL((await start.json()).url).pathname, '/oauth/authorize')
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'fixture-code', iss: issuer } })).status, 200)
  assert.equal((await app.request(legacyState, 'read', { fields: { flow: 'F2' } })).status, 401)
  assert.deepEqual(await (await app.request(legacyState, 'read', { fields: { flow: 'F6' } })).json(), { items: [] })
  assert.equal((await app.request(state, 'read', { proof: 'N'.repeat(43), fields: { flow: 'F2' } })).status, 404)
  const read = () => app.request(state, 'read', { fields: { flow: 'F2' } })
  const expected = { items: [{ id: post.uri, url: `https://bsky.app/profile/${did}/post/3lsxu6up22s2n`,
    title: post.record.text, content: { text: post.record.text, format: 'text' }, publishedAt: post.record.createdAt }] }
  assert.deepEqual(await (await read()).json(), expected)
  app.restart()
  assert.deepEqual(await (await read()).json(), expected)
  assert.equal(refreshes, 1)
  assert.equal((await read()).status, 502)
  const limited = await read()
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('retry-after'), '42')
})

test('Feishu accepts loopback completion only from the original Host proof, then reads exact author comments', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const issuer = 'https://accounts.feishu.cn/mcp'
  const resource = 'https://mcp.feishu.cn/mcp'
  const scope = 'mcp-tool:docs:get-comments mcp-tool:docs:fetch-doc offline_access'
  const local = 'http://127.0.0.1:43219/oauth/callback'
  const link = 'https://tenant.feishu.cn/docx/ExampleDoc1234'
  const author = 'ou_abcdef123456'
  let exchanges = 0
  let markdown = 'A bounded snapshot.'
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target instanceof Request ? target.url : target)
    if (url.href === 'https://mcp.feishu.cn/.well-known/oauth-protected-resource/mcp') {
      return Response.json({ resource, authorization_servers: [issuer], scopes_supported: scope.split(' ') })
    }
    if (url.href === 'https://accounts.feishu.cn/.well-known/oauth-authorization-server/mcp') {
      return Response.json({ issuer, authorization_endpoint: 'https://accounts.feishu.cn/oauth/v2/mcp/authorize',
        token_endpoint: 'https://accounts.feishu.cn/oauth/v3/token', registration_endpoint: 'https://open.feishu.cn/open-apis/app/v1/dcr',
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] })
    }
    if (url.href === 'https://open.feishu.cn/open-apis/app/v1/dcr') {
      const registration = JSON.parse(init.body)
      assert.deepEqual(registration.redirect_uris, [local])
      assert.equal(registration.scope, scope)
      return Response.json({ ...registration, client_id: 'feishu-public' }, { status: 201 })
    }
    if (url.href === 'https://accounts.feishu.cn/oauth/v3/token') {
      const fields = new URLSearchParams(init.body)
      assert.equal(fields.get('redirect_uri'), local)
      assert.equal(fields.get('resource'), resource)
      assert.equal(fields.get('code'), 'fixture')
      assert.equal(fields.get('client_id'), 'feishu-public')
      exchanges++
      return Response.json({ access_token: 'fixture', token_type: 'Bearer', scope, expires_in: 7200 })
    }
    assert.equal(url.href, resource)
    const request = target instanceof Request ? target : new Request(target, init)
    const { id, method, params } = await request.json()
    assert.equal(request.headers.get('authorization'), 'Bearer fixture')
    const reply = result => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'feishu', version: '1' } })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: [{
      name: 'get-comments', inputSchema: { type: 'object', required: ['docID'], properties: { docID: { type: 'string' } } },
    }, {
      name: 'fetch-doc', inputSchema: { type: 'object', required: ['doc_id'], properties: { doc_id: { type: 'string' }, limit: { type: 'integer' } } },
    }] })
    if (params.name === 'fetch-doc') {
      assert.deepEqual(params.arguments, { doc_id: link, limit: 8192 })
      return reply({ content: [], structuredContent: { doc_id: 'ExampleDoc1234', title: 'Selected document', markdown, has_more: true } })
    }
    assert.equal(params.name, 'get-comments')
    assert.equal(params.arguments.docID, link)
    return reply({ content: [], structuredContent: { items: [
      { comment_id: '1', user_id: author, text: 'Selected author' },
      { comment_id: '2', user_id: 'ou_other_author', text: 'Different author', reply_list: { replies: [
        { reply_id: '3', user_id: author, content: { elements: [{ text_run: { text: 'Exact reply' } }] } },
      ] } },
    ] } })
  })
  const app = harness({})
  const state = 'feishu.' + 'F'.repeat(43)
  assert.equal((await app.request(state, 'start', { fields: { redirectPort: '99999' } })).status, 400)
  const started = await app.request(state, 'start', { fields: { redirectPort: '43219' } })
  assert.equal(started.status, 200)
  assert.equal(new URL((await started.json()).url).searchParams.get('redirect_uri'), local)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'fixture' } })).status, 400)
  const complete = proof => app.request(state, 'complete', { proof, fields: { code: 'fixture' } })
  assert.equal((await complete('X'.repeat(43))).status, 404)
  assert.equal(exchanges, 0)
  assert.equal((await complete(PROOF)).status, 200)
  assert.equal((await complete(PROOF)).status, 410)
  const read = fields => app.request(state, 'read', { fields })
  const feed = await read({ flow: 'F5', resource: link + '|' + author })
  assert.equal(feed.status, 200)
  assert.deepEqual((await feed.json()).items.map(item => item.title), ['Selected author', 'Exact reply'])
  const document = await read({ flow: 'F2', resource: link })
  assert.equal(document.status, 200)
  const snapshot = await document.json()
  assert.deepEqual(snapshot.items, [{ id: snapshot.items[0].id, title: 'Selected document', url: link,
    content: { text: 'A bounded snapshot.', format: 'text', truncated: true } }])
  assert.match(snapshot.items[0].id, /^feishu-doc:[a-f0-9]{64}$/)
  assert.deepEqual(await (await read({ flow: 'F2', resource: link + '/' })).json(), snapshot)
  markdown = '文'.repeat(3000)
  const unicode = (await (await read({ flow: 'F2', resource: link })).json()).items[0].content
  assert.equal(Buffer.byteLength(unicode.text), 8190)
  assert.equal(unicode.text, '文'.repeat(2730))
  assert.equal(unicode.truncated, true)
  assert.equal((await read({ flow: 'F2', resource: link.replace('/docx/', '/base/') })).status, 400)
  assert.equal((await read({ flow: 'F5', resource: 'https://private.example/docx/ExampleDoc1234|' + author })).status, 400)
  const legacyState = 'feishu.' + 'L'.repeat(43)
  const proof = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PROOF))))
  const legacy = harness({}, new Map([['session:' + legacyState, { kind: 'session', token: 'fixture', account: '飞书', proof }]]))
  assert.equal((await legacy.request(legacyState, 'read', { fields: { flow: 'F2', resource: link } })).status, 401)
  assert.equal((await legacy.request(legacyState, 'read', { fields: { flow: 'F5', resource: link + '|' + author } })).status, 200)
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal((await read({ flow: 'F5', resource: link + '|' + author })).status, 410)
})

test('exchanges a Pleroma home grant only on its selected issuer callback and verifies the refresh identity', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const app = harness({})
  const state = 'pleroma.' + 'P'.repeat(43)
  const origin = 'https://akko.wtf'
  const callback = 'https://auth.moonweaveai.org/oauth/feeds/pleroma/akko/callback'
  const scopes = 'read:accounts read:statuses'
  const status = { url: origin + '/notice/BCAE0s5rywyWovBFaK', visibility: 'private',
    content: '<p>From Following</p>', created_at: '2026-11-06T07:02:24.000Z' }
  let exchanges = 0
  let refreshes = 0
  let revokes = 0
  let reads = 0
  let grantedScopes = scopes
  const upstream = t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.origin, origin)
    assert.equal(init.redirect, 'manual')
    if (url.pathname === '/api/v1/apps') {
      assert.equal(init.method, 'POST')
      assert.equal(init.body.get('redirect_uris'), callback)
      assert.equal(init.body.get('scopes'), scopes)
      return Response.json({ client_id: 'instance-client', client_secret: 'instance-secret' })
    }
    if (url.pathname === '/oauth/token') {
      assert.equal(init.method, 'POST')
      assert.equal(init.body.get('client_id'), 'instance-client')
      assert.equal(init.body.get('client_secret'), 'instance-secret')
      if (init.body.get('grant_type') === 'authorization_code') {
        assert.equal(init.body.get('redirect_uri'), callback)
        assert.equal(init.body.get('code'), 'fixture-code')
        exchanges++
        return Response.json({ token_type: 'Bearer', access_token: 'initial-token', refresh_token: 'initial-refresh',
          scope: grantedScopes, expires_in: 5 })
      }
      assert.equal(init.body.get('grant_type'), 'refresh_token')
      assert.equal(init.body.get('refresh_token'), 'initial-refresh')
      refreshes++
      return Response.json({ token_type: 'Bearer', access_token: 'renewed-token', refresh_token: 'renewed-refresh',
        scope: scopes, expires_in: 3600 })
    }
    if (url.pathname === '/oauth/revoke') {
      revokes++
      assert.equal(init.body.get('token'), revokes === 1 ? 'renewed-token' : 'initial-token')
      assert.equal(init.body.get('client_secret'), 'instance-secret')
      return new Response(null, { status: 200 })
    }
    if (url.pathname === '/api/v1/accounts/verify_credentials') {
      assert.equal(init.headers.authorization, refreshes ? 'Bearer renewed-token' : 'Bearer initial-token')
      return Response.json({ id: '9hptFmUF3ztxYh3Svg', acct: 'owner' })
    }
    assert.equal(url.href, origin + '/api/v1/timelines/home?limit=30')
    assert.equal(init.headers.authorization, 'Bearer renewed-token')
    reads++
    return Response.json([status, { ...status, visibility: 'direct' }, { ...status, sensitive: true }, { reblog: status }])
  })
  const start = (id, site) => app.request(id, 'start', { fields: { site } })
  assert.equal((await start(state, 'https://other.example')).status, 400)
  assert.equal(upstream.mock.callCount(), 0)
  const attempt = await (await start(state, origin)).json()
  const authorize = new URL(attempt.url)
  assert.equal(authorize.origin + authorize.pathname, origin + '/oauth/authorize')
  assert.equal(authorize.searchParams.get('redirect_uri'), callback)
  assert.equal(authorize.searchParams.get('scope'), scopes)
  assert.equal(authorize.searchParams.get('state'), state)
  assert.equal(attempt.url.includes('instance-secret'), false)
  assert.deepEqual(Object.keys(attempt).sort(), ['proofRequired', 'url'])
  const complete = (id, operation = 'pleroma/akko/callback') =>
    app.request(id, operation, { proof: '', query: { code: 'fixture-code' } })
  assert.equal((await complete(state, 'pleroma/soykaf/callback')).status, 400)
  assert.equal((await complete(state, 'callback')).status, 400)
  assert.equal(exchanges, 0)
  assert.equal((await complete(state)).status, 200)
  assert.equal((await complete(state)).status, 410)
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: 'owner@akko.wtf' })
  assert.equal((await app.request(state, 'read', { fields: { flow: 'F6' } })).status, 400)
  assert.equal((await app.request(state, 'read', { proof: 'Z'.repeat(43), fields: { flow: 'F2' } })).status, 404)
  assert.equal(refreshes, 0)
  assert.equal(reads, 0)
  app.restart()
  assert.deepEqual(await (await app.request(state, 'read', { fields: { flow: 'F2' } })).json(), {
    items: [{ id: status.url, url: status.url, title: 'From Following', publishedAt: status.created_at,
      content: { text: status.content, format: 'html' } }],
  })
  assert.equal(refreshes, 1)
  assert.equal(reads, 1)
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  app.restart()
  assert.equal((await app.request(state, 'read', { fields: { flow: 'F2' } })).status, 410)

  const broad = 'pleroma.' + 'R'.repeat(43)
  grantedScopes = scopes + ' write'
  assert.equal((await start(broad, origin)).status, 200)
  assert.equal((await complete(broad)).status, 403)
  assert.equal((await app.request(broad, 'read', { fields: { flow: 'F2' } })).status, 410)
  assert.equal(revokes, 2)
})

test('Product Hunt stays publisher-gated and uses PKCE before reading its viewer following feed', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'producthunt.' + 'P'.repeat(43)
  const disabled = harness({})
  assert.equal((await disabled.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 503)
  const active = harness({ FEED_PRODUCTHUNT_CLIENT_ID: 'publisher-public' })
  const viewer = { id: 'id123', isViewer: true, username: 'connected-user' }
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.origin, 'https://api.producthunt.com')
    if (url.pathname === '/v2/oauth/token') {
      assert.equal(init.body.get('client_id'), 'publisher-public')
      assert.equal(init.body.get('code_verifier'), VERIFIER)
      assert.equal(init.body.has('client_secret'), false)
      return Response.json({ access_token: 'fixture', token_type: 'bearer', scope: 'public private' })
    }
    assert.equal(url.pathname, '/v2/api/graphql')
    assert.equal(init.headers.authorization, 'Bearer fixture')
    const { query, variables } = JSON.parse(init.body)
    if (query.includes('FeedOwner')) return Response.json({ data: { viewer: { user: viewer } } })
    reads++
    if (query.includes('FeedCreators')) return Response.json({ data: { viewer: { user: { ...viewer, following: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } } })
    assert.ok(query.includes('FeedTopics'))
    assert.equal(variables.owner, viewer.id)
    return Response.json({ data: { viewer: { user: viewer }, topics: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } })
  })
  const started = await active.request(state, 'prepare', { fields: { verifier: VERIFIER } })
  assert.deepEqual(await started.json(), { ok: true, proofRequired: true, clientId: 'publisher-public' })
  assert.equal((await active.request(state, 'callback', { proof: '', query: { code: 'fixture' } })).status, 200)
  assert.deepEqual(await (await active.request(state, 'status')).json(), { account: '@connected-user' })
  const result = await active.request(state, 'read', { fields: { flow: 'F2' } })
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { items: [] })
  assert.equal(reads, 2)
})

test('Discord OAuth binds issuer, proof, PKCE, membership scopes, refresh and revocation', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const guild = '100000000000000001'
  const channel = '100000000000000002'
  const actor = '100000000000000003'
  let exchanges = 0
  let refreshes = 0
  let revocations = 0
  let feedReads = 0
  let refreshChangesActor = false
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.origin, 'https://discord.com')
    const path = url.pathname
    if (path.startsWith('/api/v10/oauth2/')) {
      assert.equal(init.headers.authorization, 'Basic ' + btoa('registered-discord:app-secret'))
      if (path.endsWith('/revoke')) {
        assert.equal(init.body.get('token'), 'refresh-discord')
        assert.equal(init.body.get('token_type_hint'), 'refresh_token')
        revocations++
        return new Response(null, { status: 204 })
      }
      assert.equal(path, '/api/v10/oauth2/token')
      if (init.body.get('grant_type') === 'refresh_token') {
        assert.equal(init.body.get('refresh_token'), 'refresh-discord')
        refreshes++
        return Response.json({ access_token: 'refreshed-discord', token_type: 'Bearer', expires_in: 3600 })
      }
      assert.equal(init.body.get('code_verifier'), VERIFIER)
      const code = init.body.get('code')
      assert.ok(code === 'valid-code' || code === 'broad-code')
      exchanges++
      return Response.json({
        access_token: 'discord-token', token_type: 'Bearer', refresh_token: 'refresh-discord', expires_in: 1,
        scope: code === 'broad-code' ? 'identify guilds.members.read email' : 'identify guilds.members.read',
      })
    }
    if (path === '/api/v10/users/@me') {
      const id = refreshChangesActor && init.headers.authorization === 'Bearer refreshed-discord' ? channel : actor
      return Response.json({ id, username: 'fixture-member' })
    }
    if (path === `/api/v10/users/@me/guilds/${guild}/member`) {
      assert.equal(init.headers.authorization, 'Bearer refreshed-discord')
      return Response.json({ user: { id: actor }, roles: [], pending: false })
    }
    assert.equal(init.headers.authorization, 'Bot configured-bot')
    if (path === `/api/v10/guilds/${guild}`) {
      return Response.json({ id: guild, owner_id: actor, roles: [{ id: guild, permissions: '0' }] })
    }
    if (path === `/api/v10/channels/${channel}`) {
      return Response.json({ id: channel, guild_id: guild, name: 'release', type: 5, permission_overwrites: [] })
    }
    assert.equal(path, `/api/v10/channels/${channel}/messages`)
    feedReads++
    return Response.json([{ id: '100000000000000004', channel_id: channel, type: 0,
      author: { id: actor }, content: 'Release update', timestamp: '2026-11-05T19:00:00.000Z' }])
  })
  const secrets = { FEED_DISCORD_CLIENT_ID: 'registered-discord', FEED_DISCORD_CLIENT_SECRET: 'app-secret' }
  const state = 'discord.' + 'D'.repeat(43)
  assert.equal((await harness(secrets).request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 503)
  const app = harness({ ...secrets, DISCORD_BOT_TOKEN: 'configured-bot', DISCORD_MESSAGE_CONTENT_ENABLED: 'true' })
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  const callback = (state, code, iss) => app.request(state, 'callback', { proof: '', query: { code, iss } })
  assert.equal((await callback(state, 'valid-code', 'https://discord.example')).status, 400)
  assert.equal(exchanges, 0)
  assert.equal((await callback(state, 'valid-code', 'https://discord.com')).status, 200)
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: 'fixture-member' })
  const fields = { source: 'discord', flow: 'F3', resource: `${guild}/${channel}` }
  assert.equal((await app.request(state, 'read', { proof: 'B'.repeat(43), fields })).status, 404)
  assert.equal((await app.request(state, 'read', { fields: { ...fields, source: 'microsoft-teams' } })).status, 400)
  assert.equal((await app.request(state, 'read', { fields: { ...fields, flow: 'F5' } })).status, 400)
  assert.equal(refreshes, 0)
  const read = await app.request(state, 'read', { fields })
  assert.equal(read.status, 200)
  assert.equal((await read.json()).items[0].title, 'Release update')
  assert.equal(refreshes, 1)
  assert.equal(feedReads, 1)
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal(revocations, 1)
  assert.equal((await app.request(state, 'read', { fields })).status, 410)
  const broad = 'discord.' + 'E'.repeat(43)
  assert.equal((await app.request(broad, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await callback(broad, 'broad-code', 'https://discord.com')).status, 403)
  assert.equal((await app.request(broad, 'status')).status, 403)
  const another = 'discord.' + 'F'.repeat(43)
  assert.equal((await app.request(another, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await callback(another, 'valid-code', 'https://discord.com')).status, 200)
  refreshChangesActor = true
  assert.equal((await app.request(another, 'read', { fields })).status, 403)
  assert.equal(feedReads, 1)
})

test('publisher requests resolve an independent expiring seat and share limits across caller states', async (t) => {
  const ap = 'C'.repeat(43)
  const etsy = 'E'.repeat(43)
  const stale = 'X'.repeat(43)
  const digest = proof => createHash('sha256').update(proof).digest('base64url')
  const seats = JSON.stringify({
    [digest(ap)]: { apMetadataLicense: true, apBylines: ['Riley Example'], expiresAt: Date.now() + 60000 },
    [digest(etsy)]: { etsy: true, expiresAt: Date.now() + 60000 },
    [digest(stale)]: { etsy: true, expiresAt: Date.now() - 1 },
  })
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    requests++
    const url = new URL(target)
    if (url.origin === 'https://api.ap.org') {
      assert.equal(init.headers['x-api-key'], 'licensed-test-key')
      assert.equal(url.searchParams.get('in_my_plan'), 'true')
      return Response.json({ data: { query: url.searchParams.get('q'), current_item_count: 1, items: [{ item: {
        altids: { itemid: 'b'.repeat(32) }, type: 'text', pubstatus: 'usable', signals: ['newscontent'],
        bylines: [{ by: 'Riley Example' }], headline: 'Selected AP headline', versioncreated: '2026-11-05T19:00:00.000Z',
        renditions: { full: 'restricted provider URL' },
      } }] } })
    }
    assert.equal(url.href, 'https://openapi.etsy.com/v3/application/shops/42/listings/active?limit=20')
    assert.equal(init.headers['x-api-key'], 'publisher-key:publisher-secret')
    return Response.json({ count: 1, results: [{ listing_id: 48, shop_id: 42, state: 'active', title: 'Selected shop listing',
      url: 'https://www.etsy.com/listing/48/example', original_creation_timestamp: 1793818800 }] })
  })
  const base = { FEED_PUBLISHER_SEATS: seats, FEED_AP_API_KEY: 'licensed-test-key',
    FEED_ETSY_KEYSTRING: 'publisher-key', FEED_ETSY_SHARED_SECRET: 'publisher-secret' }
  const app = harness({ ...base, FEED_AP_VIEWING_LICENSE: 'enabled' })
  const read = (client, source, resource, proof, state = 'not-an-oauth-state') =>
    client.request(state, 'publisher', { proof, fields: { source, resource } })
  assert.equal((await read(app, 'etsy', '42', PROOF)).status, 403)
  assert.equal((await read(app, 'etsy', '42', stale)).status, 403)
  assert.equal((await read(app, 'ap', 'Riley Example', etsy)).status, 403)
  assert.equal((await read(app, 'ap', 'Another Example', ap)).status, 403)
  assert.equal((await read(harness(base), 'ap', 'Riley Example', ap)).status, 503)
  assert.equal(requests, 0)
  const headline = await read(app, 'ap', 'Riley Example', ap)
  assert.equal(headline.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await headline.json(), { items: [{ id: 'b'.repeat(32), title: 'Selected AP headline',
    summary: 'Associated Press · Riley Example', publishedAt: '2026-11-05T19:00:00.000Z' }] })
  const shop = await read(app, 'etsy', '42', etsy)
  assert.equal(shop.status, 200)
  assert.equal((await shop.json()).items[0].title, 'Selected shop listing')
  app.restart()
  assert.equal((await read(app, 'etsy', '42', etsy, 'github.' + 'G'.repeat(43))).status, 429)
  assert.equal((await read(app, 'ap', 'Riley Example', ap, 'linear.' + 'L'.repeat(43))).status, 429)
  assert.equal(requests, 2)
})

test('AliExpress broker restricts seller grant reads to F5 and the verified store', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    calls++
    const url = new URL(target)
    assert.equal(url.origin, 'https://api-sg.aliexpress.com')
    const form = new URLSearchParams(init.body)
    assert.equal(form.get('app_key'), 'seller-app')
    if (url.pathname === '/rest/auth/token/create') {
      assert.equal(form.get('code'), 'seller-code')
      return Response.json({ code: '0', access_token: 'seller-token', refresh_token: 'seller-refresh',
        expires_in: 3600, refresh_expires_in: 3600, account_platform: 'seller_center' })
    }
    assert.equal(url.pathname, '/sync')
    assert.equal(form.get('session'), 'seller-token')
    if (url.searchParams.get('method') === 'aliexpress.solution.merchant.profile.get') {
      return Response.json({ code: '0', shop_id: '42', merchant_login_id: 'fixture-seller' })
    }
    assert.equal(url.searchParams.get('method'), 'aliexpress.solution.product.list.get')
    const created = new Date().toISOString().slice(0, 19).replace('T', ' ')
    return Response.json({ code: '0', result: { success: true, current_page: 1, total_page: 1, product_count: 1,
      aeop_a_e_product_display_d_t_o_list: [{ product_id: '48', subject: 'Selected active listing',
        owner_member_id: 'fixture-seller', gmt_create: created }] } })
  })
  const secrets = { FEED_ALIEXPRESS_CLIENT_ID: 'seller-app', FEED_ALIEXPRESS_CLIENT_SECRET: 'fixture-app-secret' }
  const state = 'aliexpress.' + 'A'.repeat(43)
  assert.equal((await harness(secrets).request(state, 'start')).status, 503)
  const app = harness({ ...secrets, FEED_ALIEXPRESS_SELLER_READ_ENABLED: 'true' })
  const start = await app.request(state, 'start')
  const authorize = new URL((await start.json()).url)
  assert.equal(authorize.origin, 'https://api-sg.aliexpress.com')
  assert.equal(authorize.searchParams.get('state'), state)
  assert.equal(authorize.searchParams.has('scope'), false)
  const callback = await app.request(state, 'callback', { proof: '', query: { code: 'seller-code' } })
  assert.equal(callback.status, 200)
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: '42' })
  const fields = { flow: 'F5', resource: 'https://www.aliexpress.com/store/42' }
  assert.equal((await app.request(state, 'read', { proof: 'B'.repeat(43), fields })).status, 404)
  assert.equal((await app.request(state, 'read', { fields: { ...fields, flow: 'F2' } })).status, 400)
  assert.equal((await app.request(state, 'read', { fields: { ...fields, resource: '43' } })).status, 403)
  assert.equal(calls, 2)
  const read = await app.request(state, 'read', { fields })
  assert.equal(read.status, 200)
  assert.equal((await read.json()).items[0].url, 'https://www.aliexpress.com/item/48.html')
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal((await app.request(state, 'read', { fields })).status, 410)
  assert.equal(calls, 4)
})

test('VK broker validates the device callback and allows only the declared read flows', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'vk.' + 'K'.repeat(43)
  let calls = 0
  let challenge
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    calls++
    const url = new URL(target)
    const form = new URLSearchParams(init.body)
    if (url.origin === 'https://id.vk.ru') {
      if (url.pathname === '/oauth2/logout') {
        assert.equal(form.get('access_token'), 'fixture-vk-token')
        return Response.json({ response: 1 })
      }
      assert.equal(url.pathname, '/oauth2/auth')
      for (const [key, value] of url.searchParams) form.append(key, value)
      assert.equal(form.get('device_id'), 'fixture-device-id')
      assert.equal(form.get('code'), 'fixture-vk-code')
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), challenge)
      return Response.json({ access_token: 'fixture-vk-token', refresh_token: 'fixture-vk-refresh',
        expires_in: 3600, token_type: 'Bearer', user_id: 44, scope: 'wall friends', state: form.get('state') })
    }
    assert.equal(url.origin, 'https://api.vk.ru')
    assert.equal(form.get('access_token'), 'fixture-vk-token')
    if (url.pathname === '/method/users.get') return Response.json({ response: [{ id: 44 }] })
    if (url.pathname === '/method/users.getSubscriptions') {
      assert.equal(form.get('user_id'), '44')
      return Response.json({ response: { count: 1, items: [{ id: 53, type: 'group' }] } })
    }
    assert.equal(url.pathname, '/method/newsfeed.get')
    assert.equal(form.get('source_ids'), '-53')
    return Response.json({ response: { items: [{ type: 'post', source_id: -53, post_id: 62, date: 1793818800, text: 'Followed VK post' }] } })
  })
  const env = { FEED_VK_CLIENT_ID: '932163932' }
  assert.equal((await harness(env).request(state, 'start')).status, 503)
  const app = harness({ ...env, FEED_VK_SOCIAL_API_APPROVED: 'true' })
  const start = await app.request(state, 'start')
  const authorize = new URL((await start.json()).url)
  assert.equal(authorize.origin, 'https://id.vk.ru')
  assert.equal(authorize.searchParams.get('scope'), 'wall friends')
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
  challenge = authorize.searchParams.get('code_challenge')
  assert.equal((await app.request(state, 'callback', { proof: '', query: {
    code: 'fixture-vk-code', device_id: 'fixture-device-id',
  } })).status, 200)
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: '44' })
  assert.equal((await app.request(state, 'read', { fields: { flow: 'F4' } })).status, 400)
  assert.equal((await app.request(state, 'read', { fields: { flow: 'F2', resource: 'ignored' } })).status, 400)
  assert.equal((await app.request(state, 'read', { proof: 'Y'.repeat(43), fields: { flow: 'F2' } })).status, 404)
  assert.equal(calls, 2)
  const result = await app.request(state, 'read', { fields: { flow: 'F2' } })
  assert.equal(result.status, 200)
  assert.equal((await result.json()).items[0].url, 'https://vk.ru/wall-53_62')
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal((await app.request(state, 'read', { fields: { flow: 'F2' } })).status, 410)
  assert.equal(calls, 5)
})

test('Outlook consumer OAuth isolates mailbox permissions and reads an exact message body', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  let graphCalls = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.origin === 'https://login.microsoftonline.com') {
      assert.equal(url.pathname, '/consumers/oauth2/v2.0/token')
      assert.equal(init.body.get('code_verifier'), VERIFIER)
      const scope = init.body.get('code') === 'narrow' ? 'Mail.Read User.Read openid' : 'User.Read'
      return Response.json({ access_token: 'personal-outlook-grant', token_type: 'Bearer', scope })
    }
    graphCalls++
    assert.equal(url.origin, 'https://graph.microsoft.com')
    assert.equal(init.headers.authorization, 'Bearer personal-outlook-grant')
    if (url.pathname === '/v1.0/me') return Response.json({ id: 'personalGraphActor', displayName: 'Personal Inbox' })
    const row = { id: 'testMailImmutableId', subject: 'Selected mail', receivedDateTime: '2026-11-05T12:00:00Z' }
    if (url.pathname.endsWith('/testMailImmutableId')) {
      assert.match(init.headers.prefer, /ImmutableId.*body-content-type="text"/)
      return Response.json({ ...row, body: { content: 'Selected message body', contentType: 'text' } })
    }
    assert.equal(url.pathname, '/v1.0/me/messages')
    if (url.searchParams.has('$search')) return Response.json({ value: [row] })
    if (url.searchParams.get('$filter') === "flag/flagStatus eq 'flagged'") {
      return Response.json({ value: [{ ...row, flag: { flagStatus: 'flagged' } }] })
    }
    assert.equal(url.searchParams.get('$filter'), "from/emailAddress/address eq 'news@example.com'")
    return Response.json({ value: [{ ...row, from: { emailAddress: { address: 'news@example.com' } } }] })
  })
  const app = harness({ FEED_MICROSOFT_CLIENT_ID: 'fixture-personal-app' })
  const state = 'outlook.' + 'O'.repeat(43)
  const callback = code => app.request(state, 'callback', { proof: '', query: { code } })
  assert.equal((await app.request(state, 'prepare', { fields: { verifier: VERIFIER } })).status, 200)
  assert.equal((await callback('narrow')).status, 200)
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: 'Personal Inbox' })
  assert.equal((await app.request(state, 'read', { fields: { source: 'exchange', flow: 'F2', resource: 'news@example.com' } })).status, 400)
  assert.equal((await app.request(state, 'read', { fields: { source: 'outlook', flow: 'F2' } })).status, 400)
  assert.equal(graphCalls, 1)
  for (const flow of ['F2', 'F5', 'F6']) {
    const read = await app.request(state, 'read', { fields: { source: 'outlook', flow, ...(flow === 'F6' ? {} : { resource: 'news@example.com' }) } })
    assert.equal(read.status, 200)
    assert.equal((await read.json()).items[0].title, 'Selected mail')
  }
  const search = await app.request(state, 'search', { fields: { source: 'outlook', query: 'selected' } })
  assert.equal(search.status, 200)
  const message = (await search.json()).items[0]
  const detail = await app.request(state, 'detail', { fields: { source: 'outlook', id: message.id } })
  assert.equal(detail.status, 200)
  assert.deepEqual((await detail.json()).items[0].content, { text: 'Selected message body', format: 'text' })
  const inadequate = 'outlook.' + 'A'.repeat(43)
  await app.request(inadequate, 'prepare', { fields: { verifier: VERIFIER } })
  assert.equal((await app.request(inadequate, 'callback', { proof: '', query: { code: 'scope-denied' } })).status, 403)
  assert.equal(graphCalls, 6)
})

test('Nextdoor broker binds approved neighbor consent, proof, and the F5 author through a restart', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'nextdoor.' + 'N'.repeat(43)
  const credentials = { FEED_NEXTDOOR_PUBLISH_CLIENT_ID: 'approved-app', FEED_NEXTDOOR_PUBLISH_CLIENT_SECRET: 'fixture-secret' }
  const app = harness({ ...credentials, FEED_NEXTDOOR_PUBLISH_APPROVED: 'true' })
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input)
    assert.equal(init.redirect, 'manual')
    if (url.origin === 'https://auth.nextdoor.com') {
      assert.equal(url.pathname, '/v2/token')
      assert.equal(init.body.get('code'), 'nextdoor-code')
      assert.equal(init.headers.authorization, 'Basic ' + btoa('approved-app:fixture-secret'))
      return Response.json({ access_token: 'fixture-token', expires_in: 600, token_type: 'Bearer' })
    }
    assert.equal(url.origin, 'https://nextdoor.com')
    assert.equal(init.headers.authorization, 'Bearer fixture-token')
    if (url.pathname === '/external/api/partner/v1/me/') {
      return Response.json({ id: 'verified-neighbor', status: 'Activated', verified: true, is_neighbor_profile: true })
    }
    assert.equal(url.pathname, '/external/api/partner/v1/post/')
    reads++
    return Response.json({ posts: [{ id: 'post-1', author_id: 'verified-neighbor', title: 'My update', body: 'Exact post text.',
      url: 'https://nextdoor.com/p/post-1/', creation_date_epoch_seconds: 1762344700.3 }] })
  })
  assert.equal((await harness(credentials).request(state, 'start')).status, 503)
  const start = await app.request(state, 'start')
  assert.equal(start.status, 200)
  const authorization = new URL((await start.json()).url)
  assert.equal(authorization.href.split('?')[0], 'https://www.nextdoor.com/v3/authorize/')
  assert.equal(authorization.searchParams.get('state'), state)
  const callback = () => app.request(state, 'callback', { proof: '', query: { code: 'nextdoor-code' } })
  assert.equal((await callback()).status, 200)
  assert.equal(reads, 1)
  assert.equal((await callback()).status, 410)
  app.restart()
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: 'verified-neighbor' })
  const read = (flow, resource, proof = PROOF) => app.request(state, 'read', { proof, fields: { flow, resource } })
  assert.equal((await read('F5', 'self', 'X'.repeat(43))).status, 404)
  assert.equal((await read('F5', 'neighbor:somebody-else')).status, 403)
  assert.equal((await read('F5', 'agency:652558')).status, 403)
  assert.equal((await read('F2', 'self')).status, 400)
  assert.equal(reads, 1)
  const result = await read('F5', 'self')
  assert.equal(result.status, 200)
  assert.deepEqual((await result.json()).items.map(({ id, content }) => [id, content]), [
    ['post-1', { text: 'Exact post text.', format: 'text' }],
  ])
  assert.equal(reads, 2)
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal((await read('F5', 'self')).status, 410)
})

test('media Worker routes a SoundCloud grant through native follow, tag and exact detail reads', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'soundcloud.' + 'Q'.repeat(43)
  const track = { urn: 'soundcloud:tracks:31', title: 'Selected track',
    permalink_url: 'https://soundcloud.com/publisher/track', created_at: '2026-11-05T12:00:00Z', description: 'Track metadata text' }
  const activity = []
  let challenge
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.origin === 'https://secure.soundcloud.com') {
      assert.equal(url.pathname, '/oauth/token')
      assert.equal(init.body.get('code'), 'native-media-code')
      assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'), challenge)
      return Response.json({ access_token: 'media-token', refresh_token: 'media-refresh', expires_in: 3600, token_type: 'Bearer' })
    }
    assert.equal(url.origin, 'https://api.soundcloud.com')
    assert.equal(init.headers.authorization, 'OAuth media-token')
    activity.push(url.pathname)
    if (url.pathname === '/me') return Response.json({ username: 'media-viewer', id: 41, urn: 'soundcloud:users:41' })
    if (url.pathname === '/me/followings/tracks') return Response.json([track])
    if (url.pathname === '/tracks') {
      assert.equal(url.searchParams.get('tags'), 'Jazz')
      return Response.json({ collection: [track] })
    }
    assert.equal(decodeURIComponent(url.pathname), '/tracks/soundcloud:tracks:31')
    return Response.json(track)
  })
  const bindings = { FEED_SOUNDCLOUD_CLIENT_ID: 'test-app', FEED_SOUNDCLOUD_CLIENT_SECRET: 'test-secret' }
  assert.equal((await harness(bindings).request(state, 'start')).status, 503)
  const app = harness({ ...bindings, FEED_SOUNDCLOUD_APPROVED: 'true' })
  const prepared = await app.request(state, 'start')
  const url = new URL((await prepared.json()).url)
  assert.equal(url.origin, 'https://secure.soundcloud.com')
  challenge = url.searchParams.get('code_challenge')
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'native-media-code' } })).status, 200)
  assert.equal((await app.request(state, 'read', { fields: { source: 'spotify', flow: 'F2' } })).status, 400)
  assert.equal((await app.request(state, 'read', { fields: { flow: 'F3' } })).status, 400)
  const follows = await app.request(state, 'read', { fields: { flow: 'F2' } })
  assert.equal(follows.status, 200)
  const [item] = (await follows.json()).items
  assert.equal(item.id, 'soundcloud:tracks:31')
  const tagged = await app.request(state, 'read', { fields: { flow: 'F3', resource: 'Jazz' } })
  assert.equal(tagged.status, 200)
  const detail = await app.request(state, 'detail', { fields: { source: 'soundcloud', id: item.id } })
  assert.equal(detail.status, 200)
  assert.equal((await detail.json()).items[0].content.text, 'Track metadata text')
  assert.equal(activity.length, 4)
})

test('publisher restricts Trustpilot viewing to the seat business unit and exact flows', async (t) => {
  const proof = 'T'.repeat(43)
  const unit = 'a'.repeat(24)
  const digest = createHash('sha256').update(proof).digest('base64url')
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    requests++
    const url = new URL(target)
    assert.equal(url.origin, 'https://api.trustpilot.com')
    assert.equal(url.pathname, `/v1/business-units/${unit}/reviews`)
    assert.equal(init.headers.apikey, 'test-api-key')
    return Response.json({ reviews: [{ id: 'b'.repeat(24), businessUnit: { id: unit }, title: 'Provider review',
      text: 'A real review body', stars: 5, createdAt: '2026-11-05T00:00:00Z', consumer: { id: 'must-not-escape' } }] })
  })
  const app = harness({ FEED_TRUSTPILOT_API_KEY: 'test-api-key', FEED_TRUSTPILOT_VIEWING_LICENSE: 'enabled',
    FEED_PUBLISHER_SEATS: JSON.stringify({ [digest]: { expiresAt: Date.now() + 60000,
      trustpilotReviewLicense: true, trustpilotBusinessUnits: [unit] } }) })
  const read = (flow, resource) => app.request('irrelevant', 'publisher', { proof, fields: { source: 'trustpilot', flow, resource } })
  assert.equal((await read('F4', unit)).status, 400)
  assert.equal((await read('F5', 'e'.repeat(24))).status, 403)
  assert.equal(requests, 0)
  const result = await read('F3', unit)
  assert.equal(result.status, 200)
  const data = await result.json()
  assert.equal(data.items[0].title, 'Provider review')
  assert.doesNotMatch(JSON.stringify(data), /must-not-escape|test-api-key/)
  assert.equal((await read('F5', unit)).status, 429)
  assert.equal(requests, 1)
})

test('connects WordPress Reader and isolates its native following selector', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const app = harness({ FEED_WORDPRESS_CLIENT_ID: 'publisher', FEED_WORDPRESS_CLIENT_SECRET: 'fixture-secret' })
  const state = 'wordpress.' + 'W'.repeat(43)
  let scope = 'read,users'
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.origin, 'https://public-api.wordpress.com')
    if (url.pathname === '/oauth2/token') {
      assert.equal(init.body.get('client_secret'), 'fixture-secret')
      assert.equal(init.body.get('redirect_uri'), 'https://auth.moonweaveai.org/oauth/feeds/callback')
      return Response.json({ access_token: 'fixture-token', token_type: 'bearer', scope })
    }
    assert.equal(init.headers.authorization, 'Bearer fixture-token')
    if (url.pathname === '/rest/v1.1/me') return Response.json({ ID: 4, username: 'reader-owner' })
    assert.equal(url.pathname, '/rest/v1.1/read/following/')
    assert.equal(url.searchParams.get('number'), '20')
    reads++
    return Response.json({ posts: [{ site_ID: 8, ID: 22, title: 'Followed post', URL: 'https://followed.wordpress.com/post/',
      date: '2026-11-06T00:00:00Z', content: '<p>Full article</p>' }] })
  })
  const prepare = key => app.request(key, 'prepare', { fields: { verifier: VERIFIER } })
  const finish = key => app.request(key, 'callback', { proof: '', query: { code: 'fixture' } })
  assert.equal((await prepare(state)).status, 200)
  assert.equal((await finish(state)).status, 200)
  assert.deepEqual(await (await app.request(state, 'status')).json(), { account: 'reader-owner' })
  const read = (fields, proof = PROOF) => app.request(state, 'read', { fields, proof })
  assert.equal((await read({ flow: 'F2', resource: 'reader' }, 'N'.repeat(43))).status, 404)
  assert.equal((await read({ flow: 'F2', resource: 'https://another.wordpress.com' })).status, 400)
  assert.equal((await read({ flow: 'F2', resource: 'reader', source: 'eventbrite' })).status, 400)
  assert.equal((await read({ flow: 'F5', resource: 'reader' })).status, 400)
  assert.equal(reads, 0)
  const items = (await (await read({ flow: 'F2', resource: 'reader', source: 'wordpress' })).json()).items
  assert.deepEqual(items, [{ id: 'wordpress:8:22', title: 'Followed post', url: 'https://followed.wordpress.com/post/',
    publishedAt: '2026-11-06T00:00:00Z', content: { text: '<p>Full article</p>', format: 'html' } }])
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  app.restart()
  assert.equal((await read({ flow: 'F2', resource: 'reader' })).status, 410)
  scope = 'global'
  const broaderState = 'wordpress.' + 'Q'.repeat(43)
  assert.equal((await prepare(broaderState)).status, 200)
  assert.equal((await finish(broaderState)).status, 403)
})

test('gates Eventbrite consent and reads only the selected organizer in the connected organization', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'eventbrite.' + 'E'.repeat(43)
  const env = { FEED_EVENTBRITE_CLIENT_ID: 'publisher', FEED_EVENTBRITE_CLIENT_SECRET: 'fixture-secret' }
  const prepare = app => app.request(state, 'prepare', { fields: { verifier: VERIFIER } })
  assert.equal((await prepare(harness(env))).status, 503)
  const app = harness({ ...env, FEED_EVENTBRITE_APPROVED: 'true' })
  let eventReads = 0
  let descriptions = 0
  const event = { id: '1234', organization_id: '43', organizer_id: '91', name: { text: 'Public event' },
    url: 'https://www.eventbrite.com/e/public-event-tickets-1234', listed: true, status: 'live', published: '2026-11-06T00:00:00Z' }
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.href === 'https://www.eventbrite.com/oauth/token') {
      assert.equal(init.body.get('grant_type'), 'authorization_code')
      assert.equal(init.body.get('client_secret'), 'fixture-secret')
      return Response.json({ access_token: 'organizer-grant', token_type: 'bearer' })
    }
    assert.equal(url.origin, 'https://www.eventbriteapi.com')
    assert.equal(init.headers.authorization, 'Bearer organizer-grant')
    if (url.pathname === '/v3/users/me/') return Response.json({ id: '1', name: 'Connected organizer' })
    const pagination = { has_more_items: false }
    if (url.pathname === '/v3/users/me/organizations/') return Response.json({ organizations: [{ id: '43' }], pagination })
    if (url.pathname === '/v3/events/1234/') return Response.json(event)
    if (url.pathname === '/v3/events/1234/description/') {
      descriptions++
      return Response.json({ description: '<div>Original event body</div>' })
    }
    eventReads++
    assert.equal(url.pathname, '/v3/organizations/43/events/')
    assert.equal(url.searchParams.get('organizer_filter'), '91')
    return Response.json({ pagination, events: [event] })
  })
  assert.equal((await prepare(app)).status, 200)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'fixture' } })).status, 200)
  const read = (resource, flow = 'F5') => app.request(state, 'read', { fields: { flow, resource, source: 'eventbrite' } })
  assert.equal((await read('91')).status, 400)
  assert.equal((await read('43/91', 'F2')).status, 400)
  assert.equal((await read('44/91')).status, 403)
  assert.equal(eventReads, 0)
  const result = await read('43/91')
  assert.equal(result.status, 200)
  assert.deepEqual((await result.json()).items.map(row => row.title), ['Public event'])
  assert.equal(eventReads, 1)
  const detail = (resource, proof = PROOF) => app.request(state, 'detail', {
    proof, fields: { id: event.id, source: 'eventbrite', resource },
  })
  assert.equal((await app.request(state, 'search', { fields: { source: 'eventbrite', query: 'event', resource: '43/91' } })).status, 400)
  assert.equal((await detail('43/91', 'X'.repeat(43))).status, 404)
  assert.equal((await detail('44/91')).status, 403)
  assert.equal((await detail('43/92')).status, 404)
  assert.equal(descriptions, 0)
  assert.deepEqual((await (await detail('43/91')).json()).items[0].content, { text: '<div>Original event body</div>', format: 'html' })
  assert.equal(descriptions, 1)
  event.listed = false
  assert.equal((await detail('43/91')).status, 404)
  assert.equal(descriptions, 1)
})

test('binds Plurk OAuth 1.0a to the original temporary credential and reads followed authors only', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'plurk.' + 'P'.repeat(43)
  const env = { FEED_PLURK_CONSUMER_KEY: 'publisher', FEED_PLURK_CONSUMER_SECRET: 'fixture-secret' }
  const app = harness(env)
  const timeline = [
    { plurk_id: 42, owner_id: 7, user_id: 7, posted: 'Fri, 06 Nov 2026 01:03:00 GMT', content_raw: 'Authorized post\nArticle' },
    { plurk_id: 43, owner_id: 9, user_id: 9, content_raw: 'Friend outside the following list' },
    { plurk_id: 44, owner_id: 1, user_id: 1, content_raw: 'Own post' },
    { plurk_id: 45, owner_id: 7, user_id: 7, replurker_id: 9, content_raw: 'Replurk' },
  ]
  let tokenExchanges = 0
  let timelineReads = 0
  const nonces = new Set()
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    assert.equal(url.origin, 'https://www.plurk.com')
    assert.equal(init.redirect, 'manual')
    const fields = Object.fromEntries([...init.headers.authorization.matchAll(/(oauth_[a-z_]+)="([^"]+)"/g)]
      .map(([, key, value]) => [key, decodeURIComponent(value)]))
    assert.equal(fields.oauth_consumer_key, 'publisher')
    assert.equal(fields.oauth_signature_method, 'HMAC-SHA1')
    assert.ok(!nonces.has(fields.oauth_nonce))
    nonces.add(fields.oauth_nonce)
    assert.ok(fields.oauth_signature)
    if (url.pathname === '/OAuth/request_token') {
      assert.equal(fields.oauth_callback, 'https://auth.moonweaveai.org/oauth/feeds/callback?state=' + state)
      assert.equal(fields.oauth_token, undefined)
      return new Response('oauth_token=temporary&oauth_token_secret=temporary-secret&oauth_callback_confirmed=true')
    }
    if (url.pathname === '/OAuth/access_token') {
      tokenExchanges++
      assert.equal(fields.oauth_token, 'temporary')
      assert.equal(fields.oauth_verifier, 'fixture-verifier')
      return new Response('oauth_token=connected&oauth_token_secret=connected-secret')
    }
    assert.equal(fields.oauth_token, 'connected')
    if (url.pathname === '/APP/Users/me') return Response.json({ id: 1, nick_name: 'Reader' })
    if (url.pathname === '/APP/FriendsFans/getFollowingByOffset') {
      assert.equal(url.searchParams.get('offset'), '0')
      assert.equal(url.searchParams.get('limit'), '10')
      return Response.json([{ id: 1 }, { id: 7 }])
    }
    assert.equal(url.pathname, '/APP/Timeline/getPlurks')
    assert.equal(url.searchParams.get('limit'), '20')
    timelineReads++
    return Response.json({ plurks: timeline })
  })
  assert.equal((await harness({}).request(state, 'start')).status, 503)
  const start = async () => {
    const started = await app.request(state, 'start')
    assert.equal(started.status, 200)
    const consent = new URL((await started.json()).url)
    assert.equal(consent.origin + consent.pathname, 'https://www.plurk.com/OAuth/authorize')
    assert.equal(consent.searchParams.get('oauth_token'), 'temporary')
    assert.match(consent.searchParams.get('deviceid'), /^[a-f0-9]{32}$/)
    assert.equal(consent.searchParams.get('state'), null)
  }
  const finish = oauth_token => app.request(state, 'callback', {
    proof: '', query: { oauth_token, oauth_verifier: 'fixture-verifier' },
  })
  const wrongApp = harness(env)
  assert.equal((await wrongApp.request(state, 'start')).status, 200)
  assert.equal((await wrongApp.request(state, 'callback', { proof: '',
    query: { oauth_token: 'different', oauth_verifier: 'fixture-verifier' } })).status, 403)
  assert.equal(tokenExchanges, 0)
  await start()
  assert.equal((await finish('temporary')).status, 200)
  assert.equal((await finish('temporary')).status, 410)
  assert.equal(tokenExchanges, 1)
  const read = (fields, proof = PROOF) => app.request(state, 'read', { fields, proof })
  assert.equal((await read({ flow: 'F2' }, 'X'.repeat(43))).status, 404)
  assert.equal((await read({ flow: 'F5' })).status, 400)
  assert.equal((await read({ flow: 'F2', resource: 'other' })).status, 400)
  assert.equal(timelineReads, 0)
  app.restart()
  assert.deepEqual(await (await read({ flow: 'F2' })).json(), { items: [
    { id: '42', title: 'Authorized post', url: 'https://www.plurk.com/p/16', publishedAt: '2026-11-06T01:03:00.000Z',
      content: { text: 'Authorized post\nArticle', format: 'text' } },
  ] })
  assert.equal((await app.request(state, 'disconnect')).status, 204)
  assert.equal((await read({ flow: 'F2' })).status, 410)
})

test('Expedia press requires the exact F5 publisher seat and returns metadata only', async (t) => {
  const proof = 'P'.repeat(43)
  const digest = createHash('sha256').update(proof).digest('base64url')
  const key = 'fixture-press-key'
  const app = harness({ FEED_EXPEDIA_Q4_API_KEY: key, FEED_EXPEDIA_PRESS_VIEWING_LICENSE: 'enabled',
    FEED_PUBLISHER_SEATS: JSON.stringify({ [digest]: { expiresAt: Date.now() + 60000, expediaPressLicense: true } }) })
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    requests++
    assert.equal(init.redirect, 'manual')
    const url = new URL(target)
    assert.equal(url.origin + url.pathname, 'https://ir.expediagroup.com/feed/PressRelease.svc/GetPressReleaseList')
    assert.equal(url.searchParams.get('apiKey'), key)
    assert.equal(url.searchParams.get('bodyType'), '0')
    return Response.json({ GetPressReleaseListResult: [{
      PressReleaseId: 8, Headline: 'Quarterly results', LanguageId: 1,
      PressReleaseDate: '/Date(1793923200000)/', Body: 'Discard body',
      LinkToDetailPage: '/news-and-events/news/news-details/2026/quarterly-results/default.aspx',
    }] })
  })
  const view = (flow, resource, presented = proof) => app.request('irrelevant', 'publisher', {
    proof: presented, fields: { source: 'expedia', flow, resource },
  })
  assert.equal((await view('F5', 'newsroom', 'X'.repeat(43))).status, 403)
  assert.equal((await view('F4', 'newsroom')).status, 400)
  assert.equal((await view('F5', 'other-newsroom')).status, 400)
  assert.equal(requests, 0)
  const response = await view('F5', 'newsroom')
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(data.items[0].title, 'Quarterly results')
  assert.doesNotMatch(JSON.stringify(data), /Discard body|fixture-press-key/)
  assert.equal((await view('F5', 'newsroom')).status, 429)
  assert.equal(requests, 1)
})

test('Drive F5 preserves the selected folder across provider pages and verifies individual action authors', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'google.' + 'V'.repeat(43)
  const proof = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PROOF))))
  const app = harness({}, new Map([['session:' + state, { kind: 'session', token: 'drive-token', account: 'Owner', proof }]]))
  const selected = 'people/1234'
  const target = { driveItem: { name: 'items/fileForThisFolder', title: 'Selected Drive file' } }
  const actor = { user: { knownUser: { personName: selected } } }
  const pages = []
  t.mock.method(globalThis, 'fetch', async (targetUrl, init) => {
    assert.equal(String(targetUrl), 'https://driveactivity.googleapis.com/v2/activity:query')
    assert.equal(init.headers.authorization, 'Bearer drive-token')
    const query = JSON.parse(init.body)
    assert.equal(query.ancestorName, 'items/' + WORKSPACE_FILE)
    assert.equal(query.itemName, undefined)
    pages.push(query.pageToken)
    if (!query.pageToken) return Response.json({ activities: [{ timestamp: WORKSPACE_TIME, actors: [actor], targets: [target], actions: [
      { detail: { edit: {} }, actor: { user: { knownUser: { personName: 'people/9999' } } } },
      { detail: { rename: {} }, actor, target },
    ] }], nextPageToken: 'provider-page-2' })
    assert.equal(query.pageToken, 'provider-page-2')
    return Response.json({ activities: [{ timeRange: { endTime: WORKSPACE_TIME }, actors: [actor],
      targets: [{ fileComment: { parent: target.driveItem } }], primaryActionDetail: { comment: {} } }] })
  })
  const resource = WORKSPACE_FILE + '/folder|' + selected
  const read = (flow, source = 'google-drive') => app.request(state, 'read', { fields: { flow, source, resource } })
  assert.equal((await read('F2')).status, 400)
  assert.equal((await read('F5', 'google-calendar')).status, 400)
  assert.deepEqual(pages, [])
  const result = await read('F5')
  assert.equal(result.status, 200)
  const rows = (await result.json()).items
  assert.deepEqual(rows.map(row => row.title), ['Selected Drive file · rename', 'Selected Drive file · comment'])
  assert.ok(rows.every(row => row.content.text.includes('Actor: ' + selected)))
  assert.doesNotMatch(JSON.stringify(rows), /people\/9999/)
  assert.deepEqual(pages, [undefined, 'provider-page-2'])
})

test('eBay reads the approved US seller category and exact retained listing description with a separate app token', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'ebay.' + 'E'.repeat(43)
  const env = { FEED_EBAY_CLIENT_ID: 'fixture-client', FEED_EBAY_CLIENT_SECRET: 'fixture-secret',
    FEED_EBAY_RUNAME: 'fixture-callback' }
  const app = harness(env)
  const id = '123456789012'
  const resource = 'seller/9355'
  let appTokens = 0
  let details = 0
  let detailSeller = 'Seller'
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const url = new URL(target)
    if (url.href === 'https://api.ebay.com/identity/v1/oauth2/token') {
      const grant = init.body.get('grant_type')
      if (grant === 'authorization_code') return Response.json({ access_token: 'owner-grant', refresh_token: 'owner-refresh', expires_in: 3600 })
      assert.equal(grant, 'client_credentials')
      assert.equal(init.body.get('scope'), 'https://api.ebay.com/oauth/api_scope')
      appTokens++
      return Response.json({ access_token: 'app-grant', expires_in: 3600 })
    }
    if (url.href === 'https://graphqlapi.ebay.com/graphql') {
      assert.equal(init.headers.authorization, 'Bearer owner-grant')
      return Response.json({ data: { user: { userId: 'approved-owner' } } })
    }
    assert.equal(init.headers.authorization, 'Bearer app-grant')
    assert.equal(init.headers['x-ebay-c-marketplace-id'], 'EBAY_US')
    if (url.pathname === '/buy/browse/v1/item_summary/search') {
      assert.equal(url.searchParams.get('category_ids'), '9355')
      assert.match(url.searchParams.get('filter'), /^sellers:\{seller\}/)
      return Response.json({ total: 1, offset: 0, itemSummaries: [{ itemId: `v1|${id}|0`,
        title: 'Selected listing', seller: { username: 'Seller' }, listingMarketplaceId: 'EBAY_US',
        categories: [{ categoryId: '9355' }], itemOriginDate: '2026-11-06T10:00:00Z' }] })
    }
    assert.equal(url.pathname, '/buy/browse/v1/item/get_item_by_legacy_id')
    assert.equal(url.searchParams.get('legacy_item_id'), id)
    details++
    return Response.json({ legacyItemId: id, title: 'Selected listing', seller: { username: detailSeller },
      listingMarketplaceId: 'EBAY_US', categoryIdPath: '15032|9355', description: '<p>Seller description</p>' })
  })
  assert.equal((await harness({ ...env, FEED_EBAY_CLIENT_SECRET: '' }).request(state, 'start')).status, 503)
  assert.equal((await app.request(state, 'start')).status, 200)
  assert.equal((await app.request(state, 'callback', { proof: '', query: { code: 'fixture' } })).status, 200)
  const detail = (broker, selection, proof = PROOF) => broker.request(state, 'detail', {
    proof, fields: { source: 'ebay', id, resource: selection },
  })
  assert.equal((await detail(app, 'seller')).status, 400)
  assert.equal((await detail(app, resource, 'X'.repeat(43))).status, 404)
  assert.equal(appTokens, 0)
  const read = await app.request(state, 'read', { fields: { flow: 'F5', resource } })
  assert.equal(read.status, 200)
  assert.equal((await read.json()).items[0].id, id)
  assert.deepEqual((await (await detail(app, resource)).json()).items[0].content, { text: '<p>Seller description</p>', format: 'html' })
  detailSeller = 'Other seller'
  assert.equal((await detail(app, resource)).status, 404)
  assert.equal(details, 2)
})

test('routes only scoped Confluence search through the matching authorized cloud', async (t) => {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual })
  t.after(() => { delete crypto.subtle.timingSafeEqual })
  const state = 'confluence.' + 'C'.repeat(43)
  const proof = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(PROOF))))
  const app = harness({}, new Map([['session:' + state, { kind: 'session', token: 'confluence-token', account: 'Owner', proof }]]))
  const cloudId = 'aaaaaaaa-1234-5678-9876-aaaaaaaaaaaa'
  const calls = []
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const request = new Request(target, init)
    assert.equal(request.url, 'https://mcp.atlassian.com/v2/mcp?tools=all')
    assert.equal(request.headers.get('authorization'), 'Bearer confluence-token')
    const { id, method, params } = await request.json()
    const reply = result => Response.json({ jsonrpc: '2.0', id, result })
    calls.push(method)
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'rovo', version: '1' } })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'tools/list') return reply({ tools: [{ name: 'searchConfluence', inputSchema: {
      type: 'object', required: ['cloudId', 'cql'], properties: { cloudId: { type: 'string' }, cql: { type: 'string' } },
    } }] })
    assert.equal(method, 'tools/call')
    assert.deepEqual(params, { name: 'searchConfluence', arguments: { cloudId, cql: 'type = page AND text ~ "release plan"' } })
    return reply({ content: [], structuredContent: { cloudId, results: [
      { content: { id: '101', type: 'page', title: 'Release plan' }, excerpt: 'Release schedule.' },
    ] } })
  })
  const fields = { source: 'confluence', query: 'release plan', resource: cloudId }
  assert.equal((await app.request(state, 'search', { proof: 'X'.repeat(43), fields })).status, 404)
  assert.equal((await app.request(state, 'search', { fields: { ...fields, resource: undefined } })).status, 400)
  assert.equal((await app.request(state, 'search', { fields: { ...fields, source: 'jira' } })).status, 400)
  assert.equal((await app.request(state, 'detail', { fields: { ...fields, id: '101' } })).status, 400)
  assert.deepEqual(calls, [])
  assert.deepEqual(await (await app.request(state, 'search', { fields })).json(),
    { items: [{ id: '101', title: 'Release plan', summary: 'Release schedule.' }] })
  assert.deepEqual(calls, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
})

test('callback errors are localized and never echo browser input or grant access to other origins', async () => {
  const url = 'https://auth.moonweaveai.org/oauth/feeds/callback?state=untrusted-input&code=private-code'
  const page = await worker.fetch(new Request(url, { headers: { 'accept-language': 'en;q=0.3,zh-Hans-CN;q=0.9' } }), {})
  assert.equal(page.status, 400)
  assert.equal(page.headers.get('content-language'), 'zh-CN')
  assert.equal(page.headers.get('cache-control'), 'no-store')
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  const html = await page.text()
  assert.match(html, /<h1>无法验证此链接<\/h1>/)
  assert.doesNotMatch(html, /untrusted-input|private-code|{{|<form| src=/)
  const csp = page.headers.get('content-security-policy')
  assert.match(csp, /default-src 'none'/)
  const nonce = /<style nonce="([a-f0-9]{32})">/.exec(html)[1]
  assert.ok(csp.includes("style-src 'nonce-" + nonce + "'"))
  assert.ok(csp.includes("script-src 'nonce-" + nonce + "'"))
  assert.ok(html.includes('<script nonce="' + nonce + '">'))
  const again = await worker.fetch(new Request(url), {})
  assert.equal(again.headers.get('content-language'), 'en')
  assert.ok(!(await again.text()).includes(nonce))
})
