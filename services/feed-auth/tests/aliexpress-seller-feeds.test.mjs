import { createHmac } from 'node:crypto'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  aliExpressSellerSelector, exchangeAliExpressSellerConsent, readAliExpressSellerFeed,
  refreshAliExpressSellerGrant, startAliExpressSellerConsent,
} from '../src/aliexpress-seller-feeds.mjs'

const env = {
  FEED_ALIEXPRESS_SELLER_READ_ENABLED: 'true', FEED_ALIEXPRESS_CLIENT_ID: 'fixture-app',
  FEED_ALIEXPRESS_CLIENT_SECRET: 'fixture-secret',
}
const session = { kind: 'session', token: 'test-access', refresh: 'test-refresh', account: '1105248064' }
const fixedTime = Date.parse('2026-11-05T21:25:00Z')
const callback = 'https://auth.moonweaveai.org/oauth/feeds/callback'
const profileMethod = 'aliexpress.solution.merchant.profile.get'
const productMethod = 'aliexpress.solution.product.list.get'
const profile = { code: '0', shop_id: session.account, merchant_login_id: 'fixture-seller' }

function checkedRequest(input, init, prefix = '') {
  const url = new URL(input)
  assert.equal(url.origin, 'https://api-sg.aliexpress.com')
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.equal(url.searchParams.has('session'), false)
  assert.equal(url.searchParams.has('access_token'), false)
  const form = new URLSearchParams(init.body)
  const signature = form.get('sign')
  form.delete('sign')
  const canonical = [...form.entries()].sort(([left], [right]) => left < right ? -1 : left === right ? 0 : 1)
    .map(([key, value]) => key + value).join('')
  assert.equal(signature, createHmac('sha256', env.FEED_ALIEXPRESS_CLIENT_SECRET).update(prefix + canonical).digest('hex').toUpperCase())
  return { url, form }
}

function listing(id, owner, created) {
  return { product_id: id, subject: 'Product ' + id, owner_member_id: owner, gmt_create: created }
}

test('AliExpress seller consent requires publisher approval and verifies the authorized shop at exchange and refresh', async () => {
  assert.throws(() => startAliExpressSellerConsent('issued-state', callback, {}), error => error.status === 503)
  const consent = new URL(startAliExpressSellerConsent('issued-state', callback, env).url)
  assert.equal(consent.href, 'https://api-sg.aliexpress.com/oauth/authorize?client_id=fixture-app&response_type=code&redirect_uri=https%3A%2F%2Fauth.moonweaveai.org%2Foauth%2Ffeeds%2Fcallback&force_auth=true&state=issued-state')
  const upstream = async (input, init) => {
    const endpoint = new URL(input).pathname.replace('/rest', '')
    if (endpoint.startsWith('/auth/token/')) {
      const { form } = checkedRequest(input, init, endpoint)
      assert.equal(form.get(endpoint.endsWith('/refresh') ? 'refresh_token' : 'code'), endpoint.endsWith('/refresh') ? 'test-refresh' : 'test-code')
      return Response.json({ code: '0', access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600, refresh_expires_in: 86400 })
    }
    const { url, form } = checkedRequest(input, init)
    assert.equal(url.searchParams.get('method'), profileMethod)
    assert.equal(form.get('session'), 'new-access')
    return Response.json(profile)
  }
  const connected = await exchangeAliExpressSellerConsent('test-code', env, upstream)
  assert.equal(connected.account, session.account)
  assert.equal(connected.refresh, 'new-refresh')
  assert.equal((await refreshAliExpressSellerGrant(session, env, upstream)).token, 'new-access')
  await assert.rejects(refreshAliExpressSellerGrant({ ...session, account: '110222' }, env, upstream), error => error.status === 403)
})

test('AliExpress accepts a usable seller grant with no refresh lifetime and drops an old refresh credential', async () => {
  const upstream = async input => Response.json(new URL(input).pathname.startsWith('/rest/auth/token/')
    ? { code: '0', access_token: 'current-access', expires_in: 3600, refresh_expires_in: 0 }
    : profile)
  const connected = await exchangeAliExpressSellerConsent('test-code', env, upstream)
  assert.equal(connected.token, 'current-access')
  assert.equal('refresh' in connected, false)
  const replaced = await refreshAliExpressSellerGrant(session, env, upstream)
  assert.equal(replaced.account, session.account)
  assert.equal('refresh' in replaced, false)
})

test('AliExpress reads only active recently created products for the selected authorized shop', async t => {
  t.mock.method(Date, 'now', () => fixedTime)
  assert.equal(aliExpressSellerSelector('https://www.aliexpress.com/store/1105248064'), session.account)
  assert.equal(aliExpressSellerSelector('https://example.com/store/1105248064'), undefined)
  let calls = 0
  const upstream = async (input, init) => {
    calls++
    const { url, form } = checkedRequest(input, init)
    const method = url.searchParams.get('method')
    assert.equal(url.pathname, '/sync')
    assert.equal(form.get('session'), session.token)
    if (method === profileMethod) return Response.json({ code: '0', aliexpress_solution_merchant_profile_get_response: profile })
    assert.equal(method, productMethod)
    const query = JSON.parse(form.get('aeop_a_e_product_list_query'))
    assert.equal(query.product_status_type, 'onSelling')
    assert.equal(query.owner_member_id, 'fixture-seller')
    assert.equal(query.gmt_create_start, '2026-10-29 00:00:00')
    assert.equal(query.page_size, 20)
    const page = query.current_page
    assert.equal(page, calls - 1)
    return Response.json({ code: '0', result: {
      success: 'true', current_page: String(page), total_page: '2', product_count: '2',
      aeop_a_e_product_display_d_t_o_list: page === 1
        ? [listing('1005001234567', 'fixture-seller', '2026-11-04 10:12:13')]
        : [listing('1005001234568', 'fixture-seller', '2026-11-05 11:12:13')],
    } })
  }
  await assert.rejects(readAliExpressSellerFeed('110222', session, env, upstream), error => error.status === 403)
  assert.equal(calls, 0)
  const rows = await readAliExpressSellerFeed(session.account, session, env, upstream)
  assert.equal(calls, 3)
  assert.deepEqual(rows.map(row => row.url), ['https://www.aliexpress.com/item/1005001234568.html', 'https://www.aliexpress.com/item/1005001234567.html'])
  assert.equal(rows[0].summary, 'AliExpress · Active listing · Created 2026-11-05 11:12:13')
  assert.equal(rows[0].publishedAt, undefined)
})

test('AliExpress distinguishes a successful empty seller page, foreign data, and expired grants', async t => {
  t.mock.method(Date, 'now', () => fixedTime)
  const empty = { success: true, current_page: 1, total_page: 0, product_count: 0 }
  const feed = result => readAliExpressSellerFeed(session.account, session, env, async input => Response.json(
    new URL(input).searchParams.get('method') === profileMethod ? profile : { code: '0', result },
  ))
  assert.deepEqual(await feed(empty), [])
  await assert.rejects(feed({ ...empty, product_count: 1 }), error => error.status === 502)
  await assert.rejects(feed({ ...empty, total_page: 1, product_count: 1,
    aeop_a_e_product_display_d_t_o_list: [listing('1005001234567', 'other-seller', '2026-11-04 10:12:13')],
  }), error => error.status === 502)
  await assert.rejects(readAliExpressSellerFeed(session.account, session, env, async () => Response.json(
    { error_response: { code: 'InvalidAccessToken', msg: 'must not surface upstream details' } },
  )), error => error.status === 401)
})
