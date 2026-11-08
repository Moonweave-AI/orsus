import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, type FeedCommand } from '../../src/feed-descriptor.ts'
import { amazonConsumerFeeds } from '../../src/feed-sources/wave4/d11-amazon.ts'
import { etsyConsumerFeeds } from '../../src/feed-sources/wave4/d11-etsy.ts'
import { airbnbConsumerFeeds } from '../../src/feed-sources/wave4/d11-airbnb.ts'
import { bookingConsumerFeeds } from '../../src/feed-sources/wave4/d11-booking-consumer.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

type ResponsePage = { url?: string; html: string }
const windows: JSDOM[] = []
afterEach(() => { for (const dom of windows.splice(0)) dom.window.close() })

function browser(initial: string, fixtures: Readonly<Record<string, string | ResponsePage>>, args = {}) {
  function at(address: string) {
    const fixture = fixtures[address]
    if (fixture === undefined) throw new Error(`Unexpected fixture navigation: ${address}`)
    const { url = address, html } = typeof fixture === 'string' ? { html: fixture } : fixture
    const dom = new JSDOM(html, { url, runScripts: 'outside-only' })
    windows.push(dom)
    return dom.window
  }
  let window = at(initial)
  return { args, fetch: vi.fn<typeof fetch>(), page: feedPageFixture({
    goto: async (url: string) => { window = at(url) },
    wait: async ({ selector }: { selector: string }) => {
      if (!window.document.querySelector(selector)) throw new Error(`Missing fixture selector: ${selector}`)
    },
    evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
      window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
  }) }
}

function local(command: FeedCommand | undefined) {
  if (command?.driver !== 'local') throw new Error('Missing browser reader')
  return command
}

const amazon = 'https://www.amazon.com'
const amazonProfile = `${amazon}/gp/profile`
const accountNav = '<div id="nav-link-accountList"><a href="/gp/css/homepage.html">Account &amp; Lists</a></div>'
const amazonActor = `<link rel="canonical" href="${amazonProfile}/amzn1.account.ACTOR123456">${accountNav}<button>Edit your public profile</button>`
const amazonProduct = '<a href="/Some-product/dp/B00C7F2RJS?ref=local"><span class="p13n-sc-truncate">Travel notebook</span></a>'

describe('Amazon consumer feeds', () => {
  it('rejects guests and verifies the original actor on native Top picks', async () => {
    const command = local(amazonConsumerFeeds.commands.F1)
    const target = `${amazon}/gp/yourstore`
    const guest = browser(amazonProfile, { [amazonProfile]: { url: `${amazon}/ap/signin`, html: '<h1>Sign in or create account</h1>' } })
    await expect(command.read(guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const feed = `${accountNav}<a href="/dp/B00QPH7PGE">Unrelated</a><div id="CardInstance1">
      <h2>Top picks for you</h2><div class="p13n-desktop-grid" data-client-recs-list="[]">${amazonProduct}</div></div>`
    await expect(command.read(browser(amazonProfile, { [amazonProfile]: amazonActor, [target]: feed }))).resolves.toEqual([
      { id: 'B00C7F2RJS', title: 'Travel notebook', url: `${amazon}/dp/B00C7F2RJS`, summary: 'Top picks for you' },
    ])
    await expect(command.read(browser(amazonProfile, { [amazonProfile]: amazonActor, [target]: feed.replace('Top picks for you', 'Best Sellers') })))
      .rejects.toThrow('Top picks for you panel unavailable')
  })

  it('keeps the Who You Follow roster separate from other Amazon links', async () => {
    const command = local(amazonConsumerFeeds.commands.F2)
    const target = `${amazon}/hz/follow/follows`
    const page = `${accountNav}<a href="/shop/unrelated">Unrelated</a>
      <main><h1>Who You Follow</h1><a href="/stores/author/B00C7F2RJS?ref=follow">An author</a>
      <a href="https://elsewhere.example/shop/nope">External</a></main>`
    await expect(command.read(browser(amazonProfile, { [amazonProfile]: amazonActor, [target]: page }, { view: 'followedAccounts' }))).resolves.toMatchObject([
      { title: 'An author', url: `${amazon}/stores/author/B00C7F2RJS`, summary: 'Who You Follow' },
    ])
  })

  it('reads followed authors’ Publication Date order without emitting roster or series rows', async () => {
    const command = local(amazonConsumerFeeds.commands.F2)
    const author = `${amazon}/stores/author/B00C7F2RJS`
    const target = `${amazon}/hz/follow/follows`
    const roster = `${accountNav}<main><h1>Who You Follow</h1><a href="${author}">An author</a>
      <a href="/shop/aBrand">A brand</a></main>`
    const html = `<main><div data-widgettype="ProductGrid" data-widgetid="author-productgrid-B00C7F2RJS">
      <button class="OptionDropdown__dropdown-button__abc">Sort by: Publication Date</button>
      <button class="OptionTag__selected__abc" aria-label="Publication Date">Publication Date</button>
      <div class="ProductGridItem__itemOuter__abc"><a href="/dp/B00QPH7PGE?ref_=ast_author_dp_rw" aria-label="New book"></a>
      <span>This title will be released on July 6, 2027.</span></div>
      <a href="/dp/B009990001?ref_=ast_author_bsi" aria-label="Related series"></a>
    </div></main>`
    const fixtures = { [amazonProfile]: amazonActor, [target]: roster, [author]: html }
    expect(command.inputChoices?.values).toEqual(['authorReleases', 'followedAccounts'])
    await expect(command.read(browser(amazonProfile, fixtures))).resolves.toEqual([
      { id: 'B00QPH7PGE', title: 'New book', url: `${amazon}/dp/B00QPH7PGE`,
        summary: 'An author · This title will be released on July 6, 2027.' },
    ])
    await expect(command.read(browser(amazonProfile, {
      ...fixtures, [author]: { url: `${amazon}/stores/author/B00QPH7PGE`, html },
    }))).rejects.toThrow('different author store')
  })

  it('collects the native New tab product grid of a followed brand', async () => {
    const command = local(amazonConsumerFeeds.commands.F2)
    const roster = `${amazon}/hz/follow/follows`
    const homeId = '4B275969-0197-4837-ACFB-6BE193491E0B'
    const newId = '14F46025-B4A0-42FB-B79D-AF480CCB1A6F'
    const home = `${amazon}/stores/Coach/page/${homeId}`
    const latest = `${amazon}/stores/page/${newId}`
    const nav = (active: boolean) => `<nav aria-label="Home page Navigation Bar">
      <ul><li data-testid="nav-item"><a href="${home}">Home</a></li>
        <li data-testid="nav-item"><a href="${latest}" ${active ? 'aria-current="page"' : ''}>New</a></li></ul></nav>`
    const newPage = `<link rel="canonical" href="${latest}">${nav(true)}
      <a href="/dp/B00QPH7PGE">Generic recommendation</a><div data-widgettype="ProductGrid">
        <a class="ProductGridItem__overlay__test" href="/dp/B0H5TF2675" aria-label="New card case"></a>
      </div>`
    const fixtures = {
      [amazonProfile]: amazonActor,
      [roster]: `${accountNav}<main><h1>Who You Follow</h1><a href="${home}">Coach</a></main>`,
      [home]: `<link rel="canonical" href="${home}">${nav(false)}`,
      [latest]: newPage,
    }
    await expect(command.read(browser(amazonProfile, fixtures))).resolves.toEqual([
      { id: 'B0H5TF2675', title: 'New card case', url: `${amazon}/dp/B0H5TF2675`, summary: 'Coach · New' },
    ])
    await expect(command.read(browser(amazonProfile, { ...fixtures, [latest]: newPage.replace(homeId, newId) })))
      .rejects.toThrow('followed brand’s New Arrivals')
    let checks = 0
    const changed = { ...fixtures, get [amazonProfile]() {
      return checks++ === 0 ? amazonActor : amazonActor.replace('ACTOR123456', 'SECOND12345')
    } }
    await expect(command.read(browser(amazonProfile, changed))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads independently selected wish lists, browsing history and order lines', async () => {
    const command = local(amazonConsumerFeeds.commands.F6)
    const list = `${amazon}/hz/wishlist/ls`
    const history = `${amazon}/gp/history`
    const orders = `${amazon}/gp/css/order-history`
    const listHtml = `${accountNav}<a role="tab" aria-selected="true">Your Lists</a><ul id="g-items">
      <li data-id="ABC123456789" data-itemid="I123"><a id="itemName_I123" href="/dp/B00C7F2RJS/">Travel notebook</a></li></ul>`
    const fixtures = { [amazonProfile]: amazonActor,
      [list]: { url: `${list}/ABC123456789`, html: listHtml },
      [history]: `${accountNav}<h2>Your Browsing History</h2><div class="p13n-ybh-grid">
        <div class="p13n-desktop-grid" data-client-recs-list='[{"id":"B00C7F2RJS"}]'>
        <a href="/dp/B00QPH7PGE">Unrelated promoted product</a><span data-csa-c-item-id="amzn1.asin.B00C7F2RJS">
        <a href="/dp/B00QPH7PGE">Unrelated offer</a>${amazonProduct}</span></div></div>`,
      [orders]: { url: `${amazon}/your-orders/orders`, html: `${accountNav}<h1>Your Orders</h1><div class="js-yo-container">
        <div class="order-card"><a class="yohtmlc-order-details-link" href="/your-orders/order-details?orderID=123-1234567-1234567">View order details</a>
        <div class="yohtmlc-item">${amazonProduct}</div></div></div>` } }
    for (const [view, id] of [['lists', 'list:ABC123456789:I123:B00C7F2RJS'], ['history', 'history:B00C7F2RJS'], ['orders', 'order:123-1234567-1234567:B00C7F2RJS']]) {
      await expect(command.read(browser(amazonProfile, fixtures, { view }))).resolves.toMatchObject([{ id, title: 'Travel notebook' }])
    }
    await expect(command.read(browser(amazonProfile, {
      ...fixtures, [history]: fixtures[history].replace('"id":"B00C7F2RJS"', '"id":"B00QPH7PGE"'),
    }, { view: 'history' }))).rejects.toThrow('did not return readable items')
    const shared = { ...fixtures, [list]: { ...fixtures[list], html: listHtml.replace('aria-selected="true"', 'aria-selected="false"') } }
    await expect(command.read(browser(amazonProfile, shared, { view: 'lists' }))).rejects.toThrow('owned wish list')
    let profiles = 0
    const switched = { ...fixtures, get [amazonProfile]() {
      return profiles++ === 0 ? amazonActor : amazonActor.replace('ACTOR123456', 'SECOND12345')
    } }
    await expect(command.read(browser(amazonProfile, switched, { view: 'history' }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('opens only the matching product detail', async () => {
    const url = `${amazon}/dp/B00C7F2RJS`
    const html = '<h1 id="productTitle">Travel notebook</h1><div id="productDescription">Original product description.</div>'
    const command = local(amazonConsumerFeeds.detail?.command)
    const fixtures = { [amazonProfile]: amazonActor, [url]: html }
    await expect(command.read(browser(amazonProfile, fixtures, { id: 'B00C7F2RJS' }))).resolves.toEqual([
      { id: 'B00C7F2RJS', title: 'Travel notebook', url, content: 'Original product description.' },
    ])
    const orderItem = 'order:123-1234567-1234567:B00C7F2RJS'
    await expect(command.read(browser(amazonProfile, fixtures, { id: orderItem }))).resolves.toMatchObject([{ id: orderItem, url }])
    const book = '<h1 id="productTitle">Travel notebook</h1><div id="bookDescription_feature_div" data-csa-c-asin="B00C7F2RJS">' +
      '<div data-a-expander-name="book_description_expander"><div class="a-expander-content">Book synopsis.</div><a>Read more</a></div></div>'
    await expect(command.read(browser(amazonProfile, { ...fixtures, [url]: book }, { id: 'history:B00C7F2RJS' })))
      .resolves.toMatchObject([{ id: 'history:B00C7F2RJS', url, content: 'Book synopsis.' }])
    await expect(command.read(browser(amazonProfile, {
      ...fixtures, [url]: { url: `${amazon}/dp/B00QPH7PGE`, html },
    }, { id: 'B00C7F2RJS' }))).rejects.toThrow('different product')
  })
})

const airbnb = 'https://www.airbnb.com'
const airbnbHome = `${airbnb}/`
const airbnbProfile = `${airbnb}/users/profile`
const airbnbActor = (id?: string) => `<script id="data-injector-instances" type="application/json">${JSON.stringify({
  root: [['UserDataToken', id ? { idStr: id } : {}]],
})}</script>${id ? '' : '<button aria-label="Log in or sign up"></button>'}`

describe('Airbnb consumer feeds', () => {
  it('reads only the selected public host’s visible listing cards', async () => {
    const host = `${airbnb}/users/show/12345`
    const card = (id: string, title: string) => `<div><div><span data-testid="listing-card-subtitle">${title}</span></div><div><a href="/rooms/${id}?tracking=1"></a></div></div>`
    const html = `<meta property="og:url" content="${host}"><main><h2 id="listings-scroller-heading">Host listings</h2>
      <div aria-labelledby="listings-scroller-heading">${card('123', 'First stay')}${card('123', 'First stay')}${card('456', 'Second stay')}</div>
      ${card('789', 'Unrelated')}</main>`
    const command = local(airbnbConsumerFeeds.commands.F5)
    expect(command.input?.kind).toBe('actor')
    await expect(command.read(browser(airbnbHome, { [airbnbHome]: '', [host]: html }, { host: '12345' }))).resolves.toEqual([
      { id: '123', title: 'First stay', url: `${airbnb}/rooms/123`, summary: 'Host 12345 · public listing' },
      { id: '456', title: 'Second stay', url: `${airbnb}/rooms/456`, summary: 'Host 12345 · public listing' },
    ])
    await expect(command.read(browser(airbnbHome, { [airbnbHome]: '', [host]: html.replace(host, `${airbnb}/users/show/777`) }, { host: '12345' })))
      .rejects.toThrow('different host profile')
    await expect(command.read(browser(airbnbHome, { [airbnbHome]: '', [host]: html.replace('listings-scroller-heading', 'other') }, { host: '12345' })))
      .rejects.toThrow('host listings unavailable')
  })

  it('keeps an experience’s public host card and exact retained description separate from a stay', async () => {
    const host = `${airbnb}/users/show/12345`
    const experience = `${airbnb}/experiences/123`
    const html = `<meta property="og:url" content="${host}"><main><h2 id="experiences-scroller-heading">Experiences</h2>
      <div aria-labelledby="experiences-scroller-heading"><div><div><span data-testid="listing-card-title">Sushi making</span>
      <span data-testid="listing-card-subtitle">Review count</span></div><div><a href="/experiences/123"></a></div></div></div></main>`
    const detail = `<link rel="canonical" href="${experience}"><main>
      <section data-section-id="Title"><h1>Sushi making</h1><p>Prepare lunch with a local chef.</p></section>
      <section data-section-id="Agenda"><h4>Shape nigiri</h4><div>Learn the hand grip.</div></section></main>`
    const fixtures = { [airbnbHome]: '', [host]: html, [experience]: detail }
    const command = local(airbnbConsumerFeeds.commands.F5)
    await expect(command.read(browser(airbnbHome, fixtures, { host: '12345' }))).resolves.toEqual([
      { id: 'experience:123', title: 'Sushi making', url: experience, summary: 'Host 12345 · public experience' },
    ])
    await expect(local(airbnbConsumerFeeds.detail?.command).read(browser(airbnbHome, fixtures, { url: experience })))
      .resolves.toEqual([{ id: 'experience:123', title: 'Sushi making', url: experience,
        content: 'Prepare lunch with a local chef.\nShape nigiri: Learn the hand grip.' }])
  })

  it('requires the signed-in native home and keeps only the homepage scroller’s listing cards', async () => {
    const card = '<div data-testid="card-container"><a href="/rooms/1011121314?ref=home">Room</a><span data-testid="listing-card-title">Cabin by the lake</span></div>'
    const content = `<main>${card}<div data-testid="content-scroller"><h2>Popular homes nearby</h2>${card}</div></main>`
    const command = local(airbnbConsumerFeeds.commands.F1)
    await expect(command.read(browser(airbnbHome, { [airbnbHome]: airbnbActor() + content })))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(command.read(browser(airbnbHome, { [airbnbHome]: airbnbActor('1234567890') + content })))
      .resolves.toEqual([{ id: '1011121314', title: 'Cabin by the lake', summary: 'Popular homes nearby', url: `${airbnb}/rooms/1011121314` }])
  })

  it('collects accepted connections from the native profile view and checks account changes', async () => {
    const view = `${airbnbProfile}/connections`
    const owner = airbnbActor('1234567890')
    const fixtures = { [airbnbHome]: owner,
      [airbnbProfile]: `${owner}<main><a href="${view}">Connections</a></main>`,
      [view]: `${owner}<main><section><h2>Your connections</h2><a href="/users/show/98123?tracking=1">Alex</a></section>
        <section><h2>Suggested</h2><a href="/users/show/18123">Suggested user</a></section></main>` }
    const command = local(airbnbConsumerFeeds.commands.F2)
    const args = { view: 'connections' }
    await expect(command.read(browser(airbnbHome, fixtures, args))).resolves.toMatchObject([{ id: 'connection:98123', title: 'Alex' }])
    await expect(command.read(browser(airbnbHome, { ...fixtures, [view]: fixtures[view].replace(owner, airbnbActor('55555')) }, args)))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('retains only other members’ shared Travel Map card text for the current account', async () => {
    const view = `${airbnbProfile}/connections-map`
    const owner = '1234567890'
    const actor = airbnbActor(owner)
    const globalId = (type: string, id: string) => Buffer.from(`${type}:${id}`).toString('base64')
    const trip = (id: string, ownTrip: boolean) => ({
      node: { title: 'Kyoto', subtitle: 'Oct 2026', contextualUsers: [{ isViewerProfileOwner: ownTrip }],
        trip: { id: globalId('Trip', id), scheduledItems: { reservation: 'private reservation' } } },
    })
    const map = (id: string, current = owner) => `<script id="data-injector-instances" type="application/json">${JSON.stringify({
      root: [['UserDataToken', { idStr: current }], ['NiobeClientToken', [
        [`ConnectionsMapQuery:${JSON.stringify({ userId: globalId('User', id), first: 100 })}`, {
          data: { viewer: { connectedUserTrips: { edges: [trip('OWN', true), trip('SHARED', false)] } } },
        }],
      ], 1]],
    })}</script>`
    const command = local(airbnbConsumerFeeds.commands.F2)
    const fixtures = { [airbnbHome]: actor, [view]: map(owner) }
    expect(command.inputChoices?.values).toEqual(['sharedTrips', 'connections'])
    await expect(command.read(browser(airbnbHome, fixtures))).resolves.toEqual([
      { id: 'trip:SHARED', title: 'Kyoto', summary: 'Oct 2026', url: `${view}/trips/SHARED` },
    ])
    await expect(command.read(browser(airbnbHome, { ...fixtures, [view]: map('55555') })))
      .rejects.toThrow('current account’s Travel Map')
    await expect(command.read(browser(airbnbHome, { ...fixtures, [view]: map(owner, '55555') })))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads the exact native stay-search request and VacationRental description', async () => {
    const path = '/s/Tokyo--Japan/homes'
    const url = `${airbnb}/rooms/1011121314`
    const identifier = Buffer.from('DemandStayListing:1011121314').toString('base64')
    const results = { niobeClientData: [['StaysSearch:{}', { data: { presentation: { staysSearch: {
      results: {
        seo: { pageMetadata: { canonicalUrl: path } },
        searchResults: [{ title: 'Cabin by the lake', demandStayListing: { id: identifier } }],
      },
    } } } }]] }
    const fixtures = { [airbnbHome]: airbnbActor(), [`${airbnb}${path}`]: `<script id="data-deferred-state-0" type="application/json">${JSON.stringify(results)}</script>`,
      [url]: `<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify({
        '@type': 'VacationRental', identifier, name: 'Cabin by the lake', description: 'A lakeside stay.',
      })}</script>` }
    await expect(local(airbnbConsumerFeeds.search?.command).read(browser(airbnbHome, fixtures, { query: 'Tokyo, Japan' })))
      .resolves.toEqual([{ id: '1011121314', title: 'Cabin by the lake', url }])
    await expect(local(airbnbConsumerFeeds.detail?.command).read(browser(airbnbHome, fixtures, { url })))
      .resolves.toEqual([{ id: '1011121314', title: 'Cabin by the lake', url, content: 'A lakeside stay.' }])
  })
})

it('requires Booking.com’s signed-in CAPLA actor and a named recommendation panel', async () => {
  const base = 'https://www.booking.com'
  const home = `${base}/`
  const context = `${base}/content/how_we_work.html`
  const capla = (userId?: string) => `<script data-capla-application-context type="application/json">${JSON.stringify({
    userIdentity: { type: 'customer', userId, authLevel: userId ? 1 : 0 },
    unpackedGuestAccessToken: { authenticatorAssuranceLevel: userId ? 3 : 1 },
  })}</script>`
  const signed = capla('234567')
  const panel = `<main><section><h2>Recommended for you</h2><article data-testid="property-card">
    <a href="/hotel/jp/park-lodge.en-gb.html?sid=discarded"><h3 data-testid="title">Park Lodge</h3></a></article></section></main>`
  const fixtures = { [context]: signed, [home]: signed + panel }
  const command = local(bookingConsumerFeeds.commands.F1)
  await expect(command.read(browser(context, fixtures))).resolves.toEqual([
    { id: 'jp/park-lodge', title: 'Park Lodge', url: `${base}/hotel/jp/park-lodge.en-gb.html`, summary: 'Recommended for you' },
  ])
  await expect(command.read(browser(context, { ...fixtures, [context]: capla() }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(command.read(browser(context, { ...fixtures, [home]: capla('44444') + panel }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(command.read(browser(context, { ...fixtures, [home]: signed + panel.replace('Recommended for you', 'Top destinations') })))
    .rejects.toThrow('personalized accommodation panel')
})

const etsy = 'https://www.etsy.com'
const etsyHome = `${etsy}/`
const etsyProfile = `${etsy}/people/craft-fan`
const etsyHeader = '<header><a href="/people/craft-fan">View your profile</a></header>'
const listing = '<a href="/listing/4599962419/studio-mug?tracking=123" title="Studio mug">Image</a>'

describe('Etsy consumer feeds', () => {
  it('isolates native recommendation and activity modules from merchandising cards', async () => {
    const html = `${etsyHeader}<main>
      <section><h2>Editor's Picks</h2><a href="/listing/123456/unrelated">Other</a></section>
      <section><h2>Recommended for you</h2>${listing}</section>
      <section><h2>From people you follow</h2><a href="/shop/Studio123">Studio</a></section>
      <section data-appears-component-name="Homepage_RecentlyViewedListings_ApiSpec">${listing}</section>
      <section><h2>Similar to your recent favorites</h2><a href="/listing/123456/unrelated">Unrelated</a></section></main>`
    const fixtures = { [etsyHome]: html }
    await expect(local(etsyConsumerFeeds.commands.F1).read(browser(etsyHome, fixtures))).resolves.toMatchObject([
      { id: '4599962419', title: 'Studio mug', summary: 'Recommended for you' },
    ])
    await expect(local(etsyConsumerFeeds.commands.F2).read(browser(etsyHome, fixtures, { view: 'activity' }))).resolves.toMatchObject([
      { id: 'shop:studio123', title: 'Studio', summary: 'From people you follow' },
    ])
    await expect(local(etsyConsumerFeeds.commands.F6).read(browser(etsyHome, fixtures, { view: 'history' }))).resolves.toMatchObject([
      { id: 'history:4599962419', title: 'Studio mug' },
    ])
    let homes = 0
    const switched = { get [etsyHome]() { return homes++ === 0 ? html : html.replace('craft-fan', 'other-account') } }
    await expect(local(etsyConsumerFeeds.commands.F6).read(browser(etsyHome, switched, { view: 'history' })))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(local(etsyConsumerFeeds.commands.F1).read(browser(etsyHome, {
      [etsyHome]: html.replace(etsyHeader, '<header><button>Sign in</button></header>'),
    }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('follows the current member’s native Favorite shops, Following and Favorite items controls', async () => {
    const shopUrl = `${etsyProfile}/favorites/shops`
    const itemUrl = `${etsyProfile}/favorites/items`
    const peopleUrl = `${etsyProfile}/following`
    const fixtures = { [etsyHome]: etsyHeader,
      [etsyProfile]: `${etsyHeader}<main>
        <a href="${shopUrl}">Favorite shops</a><a href="${itemUrl}">Favorite items</a><a href="${peopleUrl}">2 Following</a></main>`,
      [shopUrl]: `${etsyHeader}<main><section><h2>Favorite shops</h2><a href="/shop/Studio123">Studio</a></section></main>`,
      [peopleUrl]: `${etsyHeader}<main><section><h2>Following</h2><a href="/people/artist">Artist</a></section></main>`,
      [itemUrl]: `${etsyHeader}<main><section><h2>Favorite items</h2>${listing}</section></main>` }
    const follow = local(etsyConsumerFeeds.commands.F2)
    await expect(follow.read(browser(etsyHome, fixtures, { view: 'shops' }))).resolves.toMatchObject([{ id: 'shop:studio123' }])
    await expect(follow.read(browser(etsyHome, fixtures, { view: 'people' }))).resolves.toMatchObject([{ id: 'member:artist' }])
    await expect(local(etsyConsumerFeeds.commands.F6).read(browser(etsyHome, fixtures, { view: 'items' })))
      .resolves.toMatchObject([{ id: '4599962419', url: `${etsy}/listing/4599962419/studio-mug` }])
    const switched = { ...fixtures, [shopUrl]: fixtures[shopUrl].replace('craft-fan', 'other-account') }
    await expect(follow.read(browser(etsyHome, switched, { view: 'shops' }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads the current profile tabs and Circle roster without collecting other profiles', async () => {
    const shops = `${etsyProfile}?tab=shops`
    const circle = `${etsyProfile}/circle?type=your`
    const fixtures = {
      [etsyHome]: etsyHeader,
      [etsyProfile]: `${etsyHeader}<main><a href="${shops}">42 Favorite shops</a><a href="${circle}">1 Following</a></main>`,
      [shops]: `${etsyHeader}<main><div id="favorite-shops-content"><div><a aria-hidden="true" class="wt-card__link"
        href="/shop/Studio123?ref=favorite_shops_page"><p class="wt-text-caption-title">Studio 123</p><span>5 stars</span></a></div></div></main>`,
      [circle]: `${etsyHeader}<main><ul class="tabs"><li class="active"><a href="${circle}">Following</a></li></ul>
        <div class="members"><ul class="users"><li><div class="user-name"><a href="/people/artist"></a></div>
        <a href="/people/suggested">Suggested member</a></li></ul></div></main>`,
    }
    const follow = local(etsyConsumerFeeds.commands.F2)
    await expect(follow.read(browser(etsyHome, fixtures, { view: 'shops' }))).resolves.toMatchObject([
      { id: 'shop:studio123', title: 'Studio 123' },
    ])
    await expect(follow.read(browser(etsyHome, fixtures, { view: 'people' }))).resolves.toMatchObject([
      { id: 'member:artist', title: 'artist' },
    ])
    const wrongTab = { ...fixtures, [circle]: { url: circle.replace('type=your', 'type=in'), html: fixtures[circle] } }
    await expect(follow.read(browser(etsyHome, wrongTab, { view: 'people' }))).rejects.toThrow('current member')
    const empty = { ...fixtures, [circle]: `${etsyHeader}<main><ul class="tabs"><li class="active"><a href="${circle}">Following</a></li></ul>
      <div class="blank-slate"><div class="primary-content"><h1>Member isn't following anyone yet.</h1></div></div></main>` }
    await expect(follow.read(browser(etsyHome, empty, { view: 'people' }))).resolves.toEqual([])
  })

  it('uses Etsy’s native search and verifies the listing identity before returning its description', async () => {
    const searchUrl = `${etsy}/search?q=studio+mug`
    const url = `${etsy}/listing/4599962419/studio-mug`
    const fixtures = { [etsyHome]: '<header><button>Sign in</button></header>',
      [searchUrl]: `<main>${listing}</main>`,
      [`${etsy}/listing/4599962419`]: { url, html: `<link rel="canonical" href="${url}"><main><h1>Studio mug</h1>
        <div data-product-details-description-text-content>Hand thrown stoneware.</div></main>` } }
    await expect(local(etsyConsumerFeeds.search?.command).read(browser(etsyHome, fixtures, { query: 'studio mug' })))
      .resolves.toMatchObject([{ id: '4599962419', url }])
    const details = local(etsyConsumerFeeds.detail?.command)
    await expect(details.read(browser(etsyHome, fixtures, { id: '4599962419' })))
      .resolves.toMatchObject([{ id: '4599962419', title: 'Studio mug', content: 'Hand thrown stoneware.' }])
    await expect(details.read(browser(etsyHome, fixtures, { id: 'history:4599962419' })))
      .resolves.toMatchObject([{ id: 'history:4599962419', title: 'Studio mug' }])
    const structured = { ...fixtures, [`${etsy}/listing/4599962419`]: {
      url,
      html: `<link rel="canonical" href="${url}"><main><h1>Studio mug</h1></main>
        <script type="application/ld+json">{"@type":"Product","sku":"123456","url":"${url}","description":"Another product"}</script>
        <script type="application/ld+json">{"@type":"Product","sku":"4599962419","url":"${url}","description":"Hand thrown stoneware."}</script>`,
    } }
    await expect(details.read(browser(etsyHome, structured, { id: 'history:4599962419' })))
      .resolves.toMatchObject([{ id: 'history:4599962419', title: 'Studio mug', content: 'Hand thrown stoneware.' }])
  })
})
