import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exchangeVkConsent, readVkFeed, refreshVkGrant, revokeVkGrant, startVkConsent, vkSelector } from '../src/vk-feeds.mjs'

const env = { FEED_VK_CLIENT_ID: '123456', FEED_VK_SOCIAL_API_APPROVED: 'true' }
const callback = 'https://auth.moonweaveai.org/oauth/feeds/callback'
const state = 'vk.broker-state'
const oauth = 'https://id.vk.ru/oauth2/auth'
const scope = 'vkid.personal_info wall friends'
const session = { token: 'vk-token', refresh: 'vk-refresh', account: '43', extra: { callback, device: 'fixture-device', scope } }
const time = 1_700_000_000
const status = expected => error => error instanceof Response && error.status === expected
const noRequest = () => assert.fail('No provider request expected')

function fixture(handler, token = session.token) {
  return async (target, init) => {
    const url = new URL(target)
    assert.equal(url.origin, 'https://api.vk.ru')
    assert.equal(url.search, '')
    assert.equal(init.method, 'POST')
    assert.equal(init.body.get('v'), '5.199')
    assert.equal(init.body.get('access_token'), token)
    const { v, access_token, ...params } = Object.fromEntries(init.body)
    const result = await handler(url.pathname.slice('/method/'.length), params)
    return result instanceof Response ? result : Response.json({ response: result })
  }
}

function oauthResult(expectedState, changes = {}) {
  return {
    state: expectedState, token_type: 'Bearer', access_token: session.token, refresh_token: session.refresh,
    expires_in: 3600, user_id: 43, scope, ...changes,
  }
}

function post(owner, id, fields = {}) {
  return { owner_id: owner, from_id: owner, id, date: time, text: 'Visible post\nBody text', ...fields }
}

test('VK consent is publisher-gated and uses the broker callback and S256', async () => {
  await assert.rejects(startVkConsent(state, callback, { FEED_VK_CLIENT_ID: '123456' }), status(503))
  await assert.rejects(startVkConsent(state, callback + '?destination=other', env), status(400))
  const started = await startVkConsent(state, callback, env)
  const url = new URL(started.url)
  const challenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(started.record.verifier))).toString('base64url')
  assert.equal(url.origin + url.pathname, 'https://id.vk.ru/authorize')
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: '123456', redirect_uri: callback, response_type: 'code', scope: 'wall friends', state,
    code_challenge: challenge, code_challenge_method: 'S256',
  })
  assert.match(started.record.verifier, /^[A-Za-z0-9_-]{43}$/)
  assert.ok(!started.url.includes(started.record.verifier))
})

test('VK exchanges a state- and device-bound code and verifies the social API actor', async () => {
  const { record } = await startVkConsent(state, callback, env)
  const url = new URL(callback)
  url.search = new URLSearchParams({ state, code: 'fixture-code', device_id: session.extra.device }).toString()
  let identityCalls = 0
  const identity = fixture((method, params) => {
    assert.equal(method, 'users.get')
    assert.deepEqual(params, {})
    identityCalls++
    return [{ id: 43, first_name: 'Private profile field' }]
  })
  const connected = await exchangeVkConsent('fixture-code', url, record, env, async (target, init) => {
    if (String(target) !== oauth) return identity(target, init)
    assert.equal(init.method, 'POST')
    assert.deepEqual(Object.fromEntries(init.body), {
      grant_type: 'authorization_code', code: 'fixture-code', code_verifier: record.verifier,
      client_id: '123456', redirect_uri: callback, device_id: session.extra.device, state,
    })
    return Response.json(oauthResult(state))
  })
  assert.deepEqual({ ...connected, expiresAt: undefined }, { kind: 'session', ...session, expiresAt: undefined })
  assert.ok(connected.expiresAt > Date.now())
  assert.equal(identityCalls, 1)
  for (const key of ['state', 'device_id', 'code']) {
    const duplicate = new URL(url)
    duplicate.searchParams.append(key, 'duplicate')
    await assert.rejects(exchangeVkConsent('fixture-code', duplicate, record, env, noRequest), status(400))
  }
  for (const rejectedScope of ['vkid.personal_info', scope + ' email', 'wall']) {
    await assert.rejects(exchangeVkConsent('fixture-code', url, record, env,
      async () => Response.json(oauthResult(state, { scope: rejectedScope }))), status(403))
  }
  await assert.rejects(exchangeVkConsent('fixture-code', url, record, env,
    async target => String(target) === oauth ? Response.json(oauthResult(state)) : Response.json({ response: [{ id: 44 }] })), status(403))
})

test('VK refresh keeps its device and actor and logout invalidates the current token', async () => {
  const calls = []
  const upstream = async (url, init) => {
    calls.push(String(url))
    if (String(url) !== oauth) return Response.json({ response: [{ id: 43 }] })
    const form = Object.fromEntries(init.body)
    assert.match(form.state, /^[A-Za-z0-9_-]{43}$/)
    assert.deepEqual(form, { grant_type: 'refresh_token', refresh_token: session.refresh,
      device_id: session.extra.device, client_id: '123456', redirect_uri: callback, state: form.state })
    return Response.json(oauthResult(form.state, { access_token: 'new-access', refresh_token: 'new-refresh' }))
  }
  const rotated = await refreshVkGrant(session, env, upstream)
  assert.equal(rotated.account, '43')
  assert.equal(rotated.extra.device, session.extra.device)
  assert.equal(rotated.token, 'new-access')
  assert.equal(rotated.refresh, 'new-refresh')
  assert.deepEqual(calls, [oauth, 'https://api.vk.ru/method/users.get'])
  await assert.rejects(refreshVkGrant(session, env, async (url, init) => String(url) === oauth
    ? Response.json(oauthResult(init.body.get('state'), { user_id: 44 })) : Response.json({ response: [{ id: 44 }] })), status(403))
  await assert.rejects(refreshVkGrant(session, env,
    async () => Response.json({ error: 'invalid_grant' }, { status: 400 })), status(401))
  await revokeVkGrant(rotated, { FEED_VK_CLIENT_ID: '123456' }, async (url, init) => {
    assert.equal(url.href, 'https://id.vk.ru/oauth2/logout?client_id=123456')
    assert.equal(init.method, 'POST')
    assert.deepEqual(Object.fromEntries(init.body), { access_token: 'new-access' })
    return Response.json({ response: 1 })
  })
})

test('VK F1 reads only recommended post rows in native order with at most two cursors', async () => {
  const cursors = []
  const items = await readVkFeed('F1', undefined, session, env, fixture((method, params) => {
    assert.equal(method, 'newsfeed.getRecommended')
    assert.equal(params.count, '25')
    cursors.push(params.start_from)
    const row = (id, fields) => post(-20, id, { type: 'post', source_id: -20, ...fields })
    return params.start_from
      ? { items: [row(8), row(6)], next_from: 'third-page' }
      : { items: [row(8), { type: 'photo' }, row(7, { is_archived: true })], next_from: 'second-page' }
  }))
  assert.deepEqual(cursors, [undefined, 'second-page'])
  assert.deepEqual(items.map(item => item.id), ['wall-20_8', 'wall-20_6'])
  assert.deepEqual(items[0], { id: 'wall-20_8', title: 'Visible post', url: 'https://vk.ru/wall-20_8',
    publishedAt: '2023-11-14T22:13:20.000Z', content: { text: 'Visible post\nBody text', format: 'text' } })
})

test('VK F2 intersects the newsfeed with the current native follow list', async () => {
  const calls = []
  const items = await readVkFeed('F2', undefined, session, env, fixture((method, params) => {
    calls.push(method)
    if (method === 'users.getSubscriptions') {
      assert.deepEqual(params, { user_id: '43', extended: '1', count: '200', offset: '0' })
      return { count: 2, items: [{ type: 'profile', id: 27 }, { type: 'page', id: 50 }] }
    }
    assert.equal(method, 'newsfeed.get')
    assert.deepEqual(params, { count: '25', filters: 'post', source_ids: '27,-50' })
    return { items: [
      post(27, 1, { type: 'post', source_id: 27 }),
      post(91, 2, { type: 'post', source_id: 91 }),
      post(91, 3, { type: 'post', source_id: 27 }),
      post(-50, 4, { type: 'post', source_id: -50 }),
    ] }
  }))
  assert.deepEqual(calls, ['users.getSubscriptions', 'newsfeed.get'])
  assert.deepEqual(items.map(item => item.id), ['wall27_1', 'wall-50_4'])
  await assert.rejects(readVkFeed('F2', undefined, session, env, fixture(() => ({ count: 401, items: [] }))), status(502))
  assert.deepEqual(await readVkFeed('F2', undefined, session, env, fixture(method => {
    assert.equal(method, 'users.getSubscriptions')
    return { count: 0, items: [] }
  })), [])
})

test('VK F3 and F5 resolve the selected community or user and retain their exact posts', async () => {
  for (const [flow, url, domain, kind, owner] of [
    ['F3', 'https://vk.ru/public205', 'public205', 'page', -205],
    ['F5', 'https://vk.com/id205/', 'id205', 'user', 205],
  ]) {
    const calls = []
    const items = await readVkFeed(flow, url, session, env, fixture((method, params) => {
      calls.push(method)
      if (method === 'utils.resolveScreenName') {
        assert.deepEqual(params, { screen_name: domain })
        return { type: kind, object_id: 205 }
      }
      assert.equal(method, 'wall.get')
      assert.deepEqual(params, { domain, filter: 'owner', count: '25', offset: '0' })
      return { count: 2, items: [post(owner, 7), post(owner, 8, { from_id: 77 })] }
    }))
    assert.deepEqual(calls, ['utils.resolveScreenName', 'wall.get'])
    assert.deepEqual(items.map(item => item.id), [`wall${owner}_7`])
  }
  await assert.rejects(readVkFeed('F3', 'id205', session, env, fixture(() => ({ type: 'user', object_id: 205 }))), status(404))
  await assert.rejects(readVkFeed('F5', 'id205', session, env, fixture(method => method === 'utils.resolveScreenName'
    ? { type: 'user', object_id: 205 } : { count: 1, items: [post(999, 1)] })), status(502))
  assert.equal(vkSelector('F3', 'https://unsafe.test/public205'), undefined)
  assert.equal(vkSelector('F5', 'https://vk.ru/id205?wall=another'), undefined)
})

test('VK F6 reads native saved post wrappers and preserves the time each post was saved', async () => {
  const items = await readVkFeed('F6', undefined, session, env, fixture((method, params) => {
    assert.equal(method, 'fave.get')
    assert.deepEqual(params, { item_type: 'post', count: '25', offset: '0' })
    return { count: 2, items: [
      { type: 'post', added_date: time + 3600, post: post(-10, 14) },
      { type: 'link', added_date: time, link: { url: 'https://unsafe.test' } },
    ] }
  }))
  assert.deepEqual(items.map(({ id, publishedAt }) => [id, publishedAt]), [['wall-10_14', '2023-11-14T23:13:20.000Z']])
})

test('VK refuses nonexistent ranked feeds, malformed snapshots, and revoked or disallowed grants', async () => {
  await assert.rejects(readVkFeed('F4', undefined, session, env, noRequest), status(400))
  await assert.rejects(readVkFeed('F6', 'another-account', session, env, noRequest), status(400))
  await assert.rejects(readVkFeed('F1', undefined, session, {}, noRequest), status(503))
  await assert.rejects(readVkFeed('F1', undefined, { ...session, extra: { scope: 'vkid.personal_info' } }, env, noRequest), status(403))
  for (const [code, expected] of [[5, 401], [6, 429], [14, 403], [15, 403], [1051, 403]]) {
    await assert.rejects(readVkFeed('F1', undefined, session, env, fixture(() => Response.json({
      error: { error_code: code, error_msg: 'Provider diagnostics may include a secret' },
    }))), error => status(expected)(error) && error.body === null)
  }
  await assert.rejects(readVkFeed('F1', undefined, session, env, fixture(() => ({ items: [{ unexpected: 'not a post' }] }))), status(502))
  await assert.rejects(readVkFeed('F1', undefined, session, env,
    fixture(() => Response.json({ response: { items: [] } }, { status: 302 }))), status(502))
})
