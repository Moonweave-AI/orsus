import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { exchangeEbayConsent, readEbayFeed, readEbaySellerListings, refreshEbayGrant, startEbayConsent } from '../src/ebay-feeds.mjs'

const env = {
  FEED_EBAY_CLIENT_ID: 'publisher-client',
  FEED_EBAY_CLIENT_SECRET: 'publisher-secret',
  FEED_EBAY_RUNAME: 'publisher-registered-callback',
}
const scopes = ['buy.follow.read', 'buy.watchlist.read', 'commerce.identity.readonly']
  .map(scope => `https://api.ebay.com/oauth/api_scope/${scope}`).join(' ')
const status = expected => error => error instanceof Response && error.status === expected
const tokenUrl = 'https://api.ebay.com/identity/v1/oauth2/token'

const listing = {
  itemId: 'v1|123456789012|0', title: 'New listing', seller: { username: 'Seller' },
  itemOriginDate: '2026-11-05T09:30:00Z', categories: [{ categoryId: '9355' }], listingMarketplaceId: 'EBAY_US',
}

function upstreamBrowse(result) {
  return async (url, init) => {
    if (url === tokenUrl) {
      assert.equal(init.method, 'POST')
      assert.equal(init.headers.authorization, 'Basic ' + btoa('publisher-client:publisher-secret'))
      assert.deepEqual(Object.fromEntries(init.body), {
        grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope',
      })
      return Response.json({ access_token: 'ebay-app-token', expires_in: 7200 })
    }
    assert.equal(url.origin + url.pathname, 'https://api.ebay.com/buy/browse/v1/item_summary/search')
    assert.equal(init.headers.authorization, 'Bearer ebay-app-token')
    assert.equal(init.headers['x-ebay-c-marketplace-id'], 'EBAY_US')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      category_ids: '9355', filter: 'sellers:{seller},buyingOptions:{FIXED_PRICE|AUCTION}',
      sort: 'newlyListed', limit: '20', offset: '0',
    })
    return result instanceof Response ? result : Response.json(result)
  }
}

test('selected US seller listings use the application token and newest provider order', async () => {
  const rows = await readEbaySellerListings('seller/9355', env, upstreamBrowse({ total: 2, offset: 0, itemSummaries: [
    listing, { ...listing, itemId: 'v1|223456789012|0', title: 'Older listing', itemOriginDate: '2026-11-04T09:30:00Z' },
  ] }))
  assert.deepEqual(rows.map(({ id, url, publishedAt }) => [id, url, publishedAt]), [
    ['123456789012', 'https://www.ebay.com/itm/123456789012', '2026-11-05T09:30:00.000Z'],
    ['223456789012', 'https://www.ebay.com/itm/223456789012', '2026-11-04T09:30:00.000Z'],
  ])
  assert.deepEqual(await readEbaySellerListings('seller/9355', env, upstreamBrowse({ total: 0, offset: 0 })), [])
})

test('seller listings reject mixed sellers, categories, markets, and authorization failures', async () => {
  await assert.rejects(readEbaySellerListings('seller|other/9355', env, () => assert.fail('Invalid selector must not call eBay')), status(400))
  for (const invalid of [{ seller: { username: 'other' } }, { categories: [{ categoryId: '4' }] }, { listingMarketplaceId: 'EBAY_GB' }]) {
    const response = { total: 1, offset: 0, itemSummaries: [{ ...listing, ...invalid }] }
    await assert.rejects(readEbaySellerListings('seller/9355', env, upstreamBrowse(response)), status(502))
  }
  await assert.rejects(readEbaySellerListings('seller/9355', env, upstreamBrowse(new Response(null, { status: 403 }))), status(403))
})

function upstreamGraphql(handler) {
  return async (url, init) => {
    assert.equal(url, 'https://graphqlapi.ebay.com/graphql')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.authorization, 'Bearer ebay-user-token')
    assert.equal(init.headers['x-ebay-c-marketplace-id'], 'EBAY_US')
    const result = handler(JSON.parse(init.body))
    return result instanceof Response ? result : Response.json({ data: result })
  }
}

test('consent requests only eBay read scopes with the publisher RuName', () => {
  const consent = startEbayConsent('broker-state', env)
  const url = new URL(consent.url)
  assert.equal(url.origin + url.pathname, 'https://auth.ebay.com/oauth2/authorize')
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: env.FEED_EBAY_CLIENT_ID,
    redirect_uri: env.FEED_EBAY_RUNAME,
    response_type: 'code',
    scope: scopes,
    state: 'broker-state',
  })
  assert.deepEqual(consent.record, { kind: 'pending' })
  assert.throws(() => startEbayConsent('broker-state', {}), status(503))
})

test('the grant stores its eBay actor and refreshes without widening scopes', async () => {
  const identity = upstreamGraphql(({ query, variables }) => {
    assert.match(query, /user \{ userId \}/)
    assert.equal(variables, undefined)
    return { user: { userId: 'ebay-actor' } }
  })
  const grant = await exchangeEbayConsent('issued-code', env, async (url, init) => {
    if (url !== tokenUrl) return identity(url, init)
    assert.equal(init.headers.authorization, 'Basic ' + btoa('publisher-client:publisher-secret'))
    assert.deepEqual(Object.fromEntries(init.body), {
      grant_type: 'authorization_code',
      code: 'issued-code',
      redirect_uri: env.FEED_EBAY_RUNAME,
    })
    return Response.json({ access_token: 'ebay-user-token', expires_in: 7200, refresh_token: 'ebay-refresh' })
  })
  assert.equal(grant.account, 'eBay')
  assert.equal(grant.extra.actor, createHash('sha256').update('ebay-actor').digest('base64url'))
  assert.doesNotMatch(JSON.stringify(grant), /ebay-actor/)
  assert.equal(grant.refresh, 'ebay-refresh')
  assert.equal(grant.kind, 'session')
  assert.ok(grant.expiresAt > Date.now())
  const refreshed = await refreshEbayGrant(grant, env, async (url, init) => {
    if (url !== tokenUrl) {
      assert.equal(init.headers.authorization, 'Bearer refreshed')
      return Response.json({ data: { user: { userId: 'ebay-actor' } } })
    }
    assert.deepEqual(Object.fromEntries(init.body), {
      grant_type: 'refresh_token',
      refresh_token: grant.refresh,
      scope: scopes,
    })
    return Response.json({ access_token: 'refreshed', expires_in: 7200 })
  })
  assert.equal(refreshed.token, 'refreshed')
  assert.equal(refreshed.refresh, grant.refresh)
  assert.equal(refreshed.account, grant.account)
  await assert.rejects(
    refreshEbayGrant(grant, env, async () => Response.json({ error: 'invalid_grant' }, { status: 400 })),
    status(401),
  )
  await assert.rejects(refreshEbayGrant(grant, env, async url => url === tokenUrl
    ? Response.json({ access_token: 'refreshed', expires_in: 7200 })
    : Response.json({ data: { user: { userId: 'unrelated-actor' } } })), status(401))
})

test('F2 reads saved searches and sellers with bounded provider cursors', async () => {
  const calls = []
  const items = await readEbayFeed('F2', 'ebay-user-token', upstreamGraphql(({ query, variables }) => {
    calls.push(variables.pagination)
    if (query.includes('CantiluneSavedSearches')) {
      if (variables.pagination.pageCursor) return { userSavedSearches: {
        pagination: { nextCursor: null },
        savedSearches: [{ savedSearchId: 'search2', savedSearchName: 'Clocks', savedSearchUrl: 'https://example.org/sch/', savedAt: '2025-01-01T00:00:00Z' }],
      } }
      return { userSavedSearches: {
        pagination: { nextCursor: 'page-two' },
        savedSearches: [{ savedSearchId: 'search1', savedSearchName: 'Watches', savedSearchUrl: 'https://www.ebay.com/sch/i.html?_nkw=watch', savedAt: '2025-01-02T00:00:00Z' }],
      } }
    }
    assert.match(query, /userSavedSellers.*DATE_ADDED_DESC/)
    return { userSavedSellers: { pagination: { nextCursor: null }, savedSellers: [
      { seller: { userId: 'seller-id', username: 'seller-name' }, savedAt: '2025-01-03T00:00:00Z' },
    ] } }
  }))
  assert.deepEqual(calls, [{ maxPageSize: 15 }, { maxPageSize: 15, pageCursor: 'page-two' }, { maxPageSize: 15 }])
  assert.deepEqual(items.map(({ id, url }) => [id, url]), [
    ['saved-seller:' + createHash('sha256').update('seller-id').digest('base64url'), 'https://www.ebay.com/usr/seller-name'],
    ['saved-search:search1', 'https://www.ebay.com/sch/i.html?_nkw=watch'],
    ['saved-search:search2', undefined],
  ])
})

function watchListMock(group) {
  return upstreamGraphql(({ query, variables }) => {
    if (query.includes('CantiluneWatchList')) return { userWatchList: {
      pagination: { nextCursor: null },
      items: [{ item: { itemId: 'item1', itemIdRestReference: 'v1|123456789|0' }, startedWatchingAt: '2025-01-01' }],
    } }
    if (query.includes('CantiluneCustomLists')) return { userCustomLists: {
      __typename: 'UserCustomListsSuccess',
      customLists: [{ customListId: 'group1', name: 'Camera lenses' }],
    } }
    assert.match(query, /customListIds: \$ids/)
    assert.deepEqual(variables, { ids: ['group1'] })
    return { userCustomLists: {
      __typename: 'UserCustomListsSuccess',
      customLists: [{ customListId: group, items: { results: [
        { item: { itemId: 'item2' }, addedAt: '2025-01-02' },
      ] } }],
    } }
  })
}

test('F6 distinguishes default watch entries from verified custom groups', async () => {
  const items = await readEbayFeed('F6', 'ebay-user-token', watchListMock('group1'))
  assert.deepEqual(items, [
    { id: 'custom:group1:item2', title: 'eBay listing item2', summary: 'eBay · Camera lenses', publishedAt: '2025-01-02T00:00:00.000Z' },
    { id: 'watch:item1', title: 'eBay listing 123456789', summary: 'eBay · Default watch list', url: 'https://www.ebay.com/itm/123456789', publishedAt: '2025-01-01T00:00:00.000Z' },
  ])
  await assert.rejects(readEbayFeed('F6', 'ebay-user-token', watchListMock('unexpected-group')), status(502))
})

test('read rejects unsupported operations and discards GraphQL partial data', async () => {
  await assert.rejects(readEbayFeed('F5', 'ebay-user-token', async () => assert.fail('unexpected upstream call')), status(400))
  const rateLimit = upstreamGraphql(() => Response.json({
    errors: [{ extensions: { code: 'RATE_LIMITED' } }],
    data: { userSavedSearches: { savedSearches: [] } },
  }))
  await assert.rejects(readEbayFeed('F2', 'ebay-user-token', rateLimit), status(429))
  await assert.rejects(readEbayFeed('F6', 'ebay-user-token', upstreamGraphql(() => new Response(null, { status: 403 }))), status(403))
})
