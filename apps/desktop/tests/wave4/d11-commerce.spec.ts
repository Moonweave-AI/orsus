import { JSDOM } from 'jsdom'
import type { IPage } from '@jackwener/opencli/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { d11TemuFeed } from '../../src/feed-sources/wave4/d11-temu.ts'
import { d11SheinFeed } from '../../src/feed-sources/wave4/d11-shein.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const temu = 'https://www.temu.com/'
const shein = 'https://us.shein.com'
const best = `${shein}/NewResult/Best-Sellers-sc-0295388051.html`
const wish = `${shein}/user/wishlist`
const recent = `${shein}/user/recently_view`
const windows: JSDOM[] = []

afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close()
})

function browser(url: string, fixtures: Readonly<Record<string, string>>, cookies?: string | Readonly<Record<string, string>>,
  methods?: Partial<Record<keyof IPage, unknown>>) {
  function at(target: string) {
    const html = fixtures[target]
    if (html === undefined) throw new Error(`Unexpected navigation: ${target}`)
    const dom = new JSDOM(html, { url: target, runScripts: 'dangerously' })
    dom.window.HTMLElement.prototype.scrollIntoView = vi.fn()
    const cookie = typeof cookies === 'string' ? cookies : cookies?.[target]
    if (cookie) dom.window.document.cookie = cookie
    windows.push(dom)
    return dom.window
  }
  let window = at(url)
  return {
    args: {}, fetch: vi.fn<typeof fetch>(), page: feedPageFixture({
      goto: async (target: string) => { window = at(target) },
      wait: async ({ selector }: { selector: string }) => {
        if (!window.document.querySelector(selector)) throw new Error('Fixture element unavailable')
      },
      evaluate: async (fn: string | ((...args: unknown[]) => unknown), arg?: unknown) =>
        window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
      ...methods,
    }),
  }
}

function temuHome(isLogin: boolean, active = true): string {
  return `<script>window.__ServerRenderSuccess__=true;window.rawData=${JSON.stringify({ store: {
    pageSn: 10005, isLogin, userInfo: isLogin ? { fixtureAccount: true } : null,
  } })}</script>
  <a href="/unrelated-pick-g-6625.html"><h3 aria-label="Other product"></h3></a>
  <div role="tab" id="list-tab-0" aria-selected="${active}" aria-controls="home_recommend_list"><div title="Recommended">Recommended</div></div>
  <div role="tabpanel" id="home_recommend_list" aria-labelledby="list-tab-0"><div class="js-goods-list">
    <a href="/provider-pick-g-607295605976896.html?tracking=1"><h3 aria-label="Provider pick, Open in new tab."></h3></a>
    <a href="https://external.example/external-g-7101.html"><h3 aria-label="External pick"></h3></a>
  </div></div>`
}

describe('Temu account recommendations', () => {
  it('requires positive server login state and verifies the native active recommendation panel', async () => {
    const command = d11TemuFeed.commands.F1
    if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing Temu reader')
    const guest = browser(temu, { [temu]: temuHome(false) }, 'user_uin=stale')
    await expect(command.authPage.verifyActor(guest.page)).resolves.toBeNull()
    await expect(command.read(guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const signedIn = browser(temu, { [temu]: temuHome(true) }, 'user_uin=account42')
    await expect(command.authPage.verifyActor(signedIn.page)).resolves.toBe('account42')
    await expect(command.read(signedIn)).resolves.toEqual([
      { id: '607295605976896', title: 'Provider pick', url: `${temu}provider-pick-g-607295605976896.html` },
    ])
    await expect(command.read(browser(temu, { [temu]: temuHome(true, false) }))).rejects.toThrow('Recommended tab is unavailable')
  })

  it('reads the dedicated Best Sellers page and rejects an unscoped product list', async () => {
    const command = d11TemuFeed.commands.F4
    if (command?.driver !== 'local' || !command.origin) throw new Error('Missing Temu Best Sellers reader')
    const url = command.origin
    const card = '<a href="/ranked-pick-g-607295605976896.html"><h3 aria-label="Best seller"></h3></a>'
    const page = (heading: string) => `<main><h1>${heading}</h1>${card}</main>`
    await expect(command.read(browser(url, { [url]: page('Best Sellers') }))).resolves.toEqual([
      { id: '607295605976896', title: 'Best seller', url: `${temu}ranked-pick-g-607295605976896.html`, summary: 'Temu Best Sellers' },
    ])
    await expect(command.read(browser(url, { [url]: page('New Arrivals') }))).rejects.toThrow('Best Sellers list was unavailable')
  })

  it('reads the Temu account’s native followed shops and update lists under the same actor', async () => {
    const command = d11TemuFeed.commands.F2
    if (command?.driver !== 'local') throw new Error('Missing Temu followed stores reader')
    const url = `${temu}collect.html?title=Followed%20shops`
    const endpoint = '/api/bg/circle/c/mall/mallFavoriteListWithShopUpdateInfo'
    const fixtures = { [temu]: temuHome(true), [url]: '<main>Followed shops</main>' }
    const shop = { mallId: '2359590620938', mallName: 'My store' }
    const result = { mallFavListGoodsInfoList: [shop], shopUpdateGoodsInfoList: [{ ...shop, shopUpdateBriefText: 'New products',
      shopUpdateTimeDiffText: '2 days ago', goodsSimpleInfoList: [{ goodsId: '12345678', goodsName: 'New item' }] }] }
    const capture = (scene_code: string, result: object) => ({
      url: new URL(endpoint, temu).href, captureComplete: true, responseStatus: 200,
      requestBodyPreview: JSON.stringify({ list_id: 'res_list_collect_abcdef', page_size: 10, scene_code }),
      responsePreview: JSON.stringify({ success: true, result }),
    })
    const startNetworkCapture = vi.fn(async () => true)
    const readNetworkCapture = vi.fn(async () => [
      capture('other_scope', { mallFavListGoodsInfoList: [], shopUpdateGoodsInfoList: [] }), capture('mall_fav', result),
    ])
    const methods = { startNetworkCapture, readNetworkCapture }
    await expect(command.read(browser(temu, fixtures, 'user_uin=account42', methods))).resolves.toEqual([
      { id: 'update:2359590620938:12345678', title: 'New item', url: `${temu}goods.html?goods_id=12345678`,
        summary: 'My store · New products · 2 days ago' },
      { id: 'followed:2359590620938', title: 'My store', url: `${temu}mall.html?mall_id=2359590620938`, summary: 'Followed stores' },
    ])
    expect(startNetworkCapture.mock.calls).toEqual([[endpoint]])
    await expect(command.read(browser(temu, fixtures, { [temu]: 'user_uin=account42', [url]: 'user_uin=otherAccount' }, methods)))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    const empty = { mallFavListGoodsInfoList: [], shopUpdateGoodsInfoList: [] }
    readNetworkCapture.mockResolvedValueOnce([capture('mall_fav', empty)])
    await expect(command.read(browser(temu, fixtures, 'user_uin=account42', methods))).resolves.toEqual([])
  })

  it('collects wishlist and history independently and rejects a recommendation surface', async () => {
    const command = d11TemuFeed.commands.F6
    if (command?.driver !== 'local') throw new Error('Missing Temu wishlist and history reader')
    const saved = `${temu}wishlist.html`
    const viewed = `${temu}bgp_footprint.html`
    const list = (heading: string) => `<main><h1>${heading}</h1><a href="/product-g-90214.html"><h3 aria-label="Product"></h3></a></main>`
    const fixtures = { [temu]: temuHome(true), [saved]: list('Wishlist'), [viewed]: list('Browsing history') }
    await expect(command.read(browser(temu, fixtures, 'user_uin=account42'))).resolves.toEqual([
      { id: 'wishlist:90214', title: 'Product', url: `${temu}product-g-90214.html`, summary: 'Wishlist' },
      { id: 'history:90214', title: 'Product', url: `${temu}product-g-90214.html`, summary: 'Browsing history' },
    ])
    await expect(command.read(browser(temu, { ...fixtures, [viewed]: list('Recommended') }, 'user_uin=account42')))
      .rejects.toThrow('account list was unavailable')
  })

  it('reads only the selected store’s Most Recent request and reports its access denial', async () => {
    const command = d11TemuFeed.commands.F5
    if (command?.driver !== 'local') throw new Error('Missing Temu storefront reader')
    const store = '2359590620938'
    const url = `${temu}mall.html?mall_id=${store}`
    const endpoint = '/api/bg/circle/c/mall/newGoodsList'
    const html = '<div role="button" aria-label="Most Recent">Most Recent</div>'
    const fixtures = { [temu]: temuHome(true), [url]: html }
    const capture = (mallId: string, filterItems: string, responseStatus = 200) => ({
      url: `${temu.slice(0, -1)}${endpoint}`, captureComplete: true, responseStatus,
      requestBodyPreview: JSON.stringify({ mallId, filterItems, sceneCode: 'mall_rule' }),
      responsePreview: JSON.stringify({ success: true, result: { data: { goodsList: [
        { goods_id: '12345678', title: 'Recently listed product' },
      ] } } }),
    })
    const click = vi.fn()
    const startNetworkCapture = vi.fn(async () => true)
    const readNetworkCapture = vi.fn()
      .mockResolvedValueOnce([capture('55555555', '3:1'), capture(store, '0:1'), capture(store, '3:1')])
      .mockResolvedValueOnce([capture(store, '3:1', 403)])
    const context = browser(temu, fixtures, 'user_uin=account42', { click, startNetworkCapture, readNetworkCapture })
    await expect(command.read({ ...context, args: { store } })).resolves.toEqual([
      { id: '12345678', title: 'Recently listed product', url: `${temu}goods.html?goods_id=12345678`, summary: 'Most Recent' },
    ])
    await expect(command.read({ ...context, args: { store } })).rejects.toThrow('returned HTTP 403')
    expect(startNetworkCapture).toHaveBeenCalledWith(endpoint)
    expect(click.mock.calls[0]?.[0]).toContain('Most Recent')
    expect(d11TemuFeed.loginUrl).toBe(`${temu}login.html`)
  })

  it('reads only the selected Temu storefront’s native offer popup and retains the offer terms', async () => {
    const command = d11TemuFeed.commands.F5
    if (command?.driver !== 'local') throw new Error('Missing Temu storefront reader')
    const store = '2359590620938'
    const url = `${temu}mall.html?mall_id=${store}`
    const endpoint = '/api/bg/circle/c/mall/queryMallOffers'
    const html = '<div class="offersItemWrap-3E3BE" role="button" aria-haspopup="true">Store offers</div>'
    const fixtures = { [temu]: temuHome(true), [url]: html }
    const rich = (text: string) => [{ type: 'TEXT', text }]
    const capture = (mall_id: string, offerModule: unknown[]) => ({
      url: new URL(endpoint, temu).href, captureComplete: true, responseStatus: 200,
      requestBodyPreview: JSON.stringify({ mall_id }),
      responsePreview: JSON.stringify({ success: true, result: { mallOffersPopup: { title: 'Offers', offerModule } } }),
    })
    const module = { moduleTitle: 'Store deals', offersList: [{ offerType: 1, offerContent: {
      offerName: rich('Order discount'), offerDescription: rich('Save 10%'), offerCondition: rich('Orders over $30'),
    } }] }
    const click = vi.fn()
    const startNetworkCapture = vi.fn(async () => true)
    const readNetworkCapture = vi.fn(async () => [capture('1111111', []), capture(store, [module])])
    const methods = { click, startNetworkCapture, readNetworkCapture }
    const context = browser(temu, fixtures, 'user_uin=account42', methods)
    const id: unknown = expect.stringMatching(/^offer:[a-f0-9]{64}$/)
    await expect(command.read({ ...context, args: { store: store + '/offers' } })).resolves.toEqual([
      { id, title: 'Order discount', url,
        summary: 'Store deals', content: 'Save 10%\nOrders over $30' },
    ])
    expect(startNetworkCapture).toHaveBeenCalledWith(endpoint)
    expect(click.mock.calls[0]?.[0]).toContain('offersItemWrap')
    const switched = browser(temu, fixtures, { [temu]: 'user_uin=account42', [url]: 'user_uin=otherAccount' }, methods)
    await expect(command.read({ ...switched, args: { store: store + '/offers' } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('SHEIN native lists', () => {
  it('collects only the account Personal Center recommendation component', async () => {
    const command = d11SheinFeed.commands.F1
    if (command?.driver !== 'local' || !command.origin || !command.authCookies?.verifyActor) throw new Error('Missing SHEIN recommendation reader')
    const personal = command.origin
    const panel = (strategy: string) => `<div role="region" data-component-type="cccxRecommendFlow"
      data-component-name="PRODUCT_RECOMMEND_COMPONENT_1" data-poskey="${strategy}"><div role="list">
        <a href="/Personal-Dress-p-73543932.html?tracking=1" title="Personal recommendation"></a>
        <a href="https://elsewhere.example/Other-p-9412.html">External</a>
      </div></div>`
    const unrelated = '<a href="/Generic-Dress-p-9412.html">Unrelated homepage pick</a>'
    await expect(command.read(browser(personal, { [personal]: unrelated + panel('GeneralSimilarEdge') }))).resolves.toEqual([
      { id: '73543932', title: 'Personal recommendation', url: `${shein}/Personal-Dress-p-73543932.html` },
    ])
    await expect(command.read(browser(personal, { [personal]: panel('ProductDetailCrossSell') }))).rejects.toThrow('Fixture element unavailable')
    const login = `${shein}/user/auth/login?redirection=/user/index`
    await expect(command.read(browser(login, { [login]: panel('GeneralSimilarEdge') }))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('uses the first-party US server login marker and member ID', async () => {
    const verify = d11SheinFeed.commands.F6?.authCookies?.verifyActor
    if (!verify) throw new Error('Missing SHEIN actor verifier')
    const state = (isLogin: boolean, memberId: string) => `<script>window.gbRawData = ${JSON.stringify({ bsLibsEnvs: {
      SiteUID: 'us', forceHttp: shein, isLogin, memberId,
    } })}\ndocument.dispatchEvent(new Event("SRenderInitialPropsLoaded"));</script>`
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(state(false, '')))
      .mockResolvedValueOnce(new Response(state(true, '12345')))
      .mockResolvedValueOnce(new Response('<title>Verification</title>'))
    await expect(verify(fetch, shein)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(verify(fetch, shein)).resolves.toBe('12345')
    await expect(verify(fetch, shein)).rejects.toThrow('account state unavailable')
  })

  it('retains distinct wishlist and recently viewed membership and checks the active section', async () => {
    const command = d11SheinFeed.commands.F6
    if (command?.driver !== 'local') throw new Error('Missing SHEIN account list reader')
    const list = (className: string, active: string) => `
      <a href="/recommended-p-55678.html">Unrelated promotion</a>
      <button class="menu-item-button" aria-current="page" aria-label="${active}"></button>
      <div class="${className}"><a href="/top-p-123456.html?tracking=1" title="Account product"></a></div>`
    const fixtures = { [wish]: list('j-wish-list', 'Wish List'), [recent]: list('j-recently-view', 'Recently Viewed') }
    await expect(command.read(browser(wish, fixtures))).resolves.toEqual([
      { id: 'wishlist:123456', title: 'Account product', url: `${shein}/top-p-123456.html`, summary: 'Wish List' },
      { id: 'recently-viewed:123456', title: 'Account product', url: `${shein}/top-p-123456.html`, summary: 'Recently Viewed' },
    ])
    await expect(command.read(browser(wish, { ...fixtures, [recent]: list('j-recently-view', 'Wish List') })))
      .rejects.toThrow('account list was not rendered')
  })

  it('keeps publisher category ranks and excludes unranked and ambiguous products', async () => {
    const command = d11SheinFeed.commands.F4
    if (command?.driver !== 'local') throw new Error('Missing SHEIN ranked listings reader')
    const html = `<h2>Product list</h2><main>
      <div><a href="/Tablecloth-p-73543932.html">Tablecloth</a><span>#9 Bestseller</span><span>in Table Decorations</span></div>
      <div><a href="/Ad-p-3456.html">Ad</a></div>
      <div><a href="/Item-p-9012.html">One</a><a href="/Other-p-9013.html">Other</a><span>#1 Bestseller</span><span>in Other</span></div>
    </main>`
    await expect(command.read(browser(best, { [best]: html }))).resolves.toEqual([
      { id: '73543932', url: `${shein}/Tablecloth-p-73543932.html`, title: 'Tablecloth', summary: '#9 Bestseller in Table Decorations' },
    ])
    const challenge = `${shein}/risk/challenge`
    await expect(command.read(browser(challenge, { [challenge]: html }))).rejects.toThrow('Unexpected SHEIN Best Sellers page')
  })

  it('collects the selected store’s New Arrivals and All Discount shelves separately', async () => {
    const command = d11SheinFeed.commands.F5
    if (command?.driver !== 'local') throw new Error('Missing SHEIN storefront reader')
    const url = `${shein}/store/home?store_code=3652286555&tab=home`
    const html = `<title>SHEIN CURVE+ | SHEIN USA</title>
      <section><h2>New Arrivals</h2><a href="/New-Dress-p-73543932.html">New dress</a></section>
      <section class="ccc-store_discount"><header><div role="heading" aria-level="2">All Discount</div></header>
        <a href="/New-Dress-p-73543932.html">New dress</a></section>
      <section><h2>Recommended</h2><a href="/Other-Dress-p-12345678.html">Other dress</a></section>`
    const context = browser(url, { [url]: html })
    await expect(command.read({ ...context, args: { store: '3652286555' } })).resolves.toEqual([
      { id: '73543932', title: 'New dress', url: `${shein}/New-Dress-p-73543932.html` },
      { id: 'discount:73543932', title: 'New dress', url: `${shein}/New-Dress-p-73543932.html`, summary: 'All Discount' },
    ])
    const unscoped = browser(url, { [url]: html.replace('New Arrivals', 'Recommendations').replace('All Discount', 'Promotions') })
    await expect(command.read({ ...unscoped, args: { store: '3652286555' } })).rejects.toThrow('did not display New Arrivals or All Discount items')
    const unrelated = browser(url, { [url]: html.replace('New Arrivals', 'Recommendations').replace('ccc-store_discount', 'other-shelf') })
    await expect(command.read({ ...unrelated, args: { store: '3652286555' } })).rejects.toThrow('did not display New Arrivals or All Discount items')
  })

  it('reads SHEIN updates from the storefronts on the verified account Following page', async () => {
    const command = d11SheinFeed.commands.F2
    if (command?.driver !== 'local' || !command.origin || !command.authCookies?.verifyActor) {
      throw new Error('Missing SHEIN Following reader and account verifier')
    }
    const url = command.origin
    const home = `${shein}/`
    const shop = `${shein}/store/home?store_code=3652286555&tab=home`
    const unavailable = `${shein}/store/home?store_code=4636421711&tab=home`
    const otherCodes = ['5462738101', '5462738102', '5462738103']
    const html = `<main><h1>Following</h1><a href="/store/home?store_code=3652286555&tracking=1">My SHEIN store</a>
      <a href="/store/home?store_code=4636421711">Unavailable store</a>
      ${otherCodes.map(code => `<a href="/store/home?store_code=${code}">Store ${code}</a>`).join('')}</main>`
    const storefront = `<title>My SHEIN store | SHEIN USA</title>
      <section><h2>New Arrivals</h2><a href="/New-Dress-p-73543932.html">New dress</a></section>`
    const actor = (memberId: string) => new Response(`<script>window.gbRawData = ${JSON.stringify({ bsLibsEnvs: {
      SiteUID: 'us', forceHttp: shein, isLogin: true, memberId,
    } })}\ndocument.dispatchEvent(new Event("SRenderInitialPropsLoaded"));</script>`)
    const sessionFetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => actor('12345'))
    const fixtures = {
      [home]: '<main>Home</main>', [url]: html, [shop]: storefront, [unavailable]: '<main>Verification required</main>',
      ...Object.fromEntries(otherCodes.map(code => [`${shein}/store/home?store_code=${code}&tab=home`, storefront])),
    }
    await expect(command.read({ ...browser(url, fixtures), sessionFetch })).resolves.toEqual([
      { id: 'store:3652286555:73543932', title: 'New dress', url: `${shein}/New-Dress-p-73543932.html`, summary: 'My SHEIN store · New Arrivals' },
      ...otherCodes.map(code => ({ id: `store:${code}:73543932`, title: 'New dress',
        url: `${shein}/New-Dress-p-73543932.html`, summary: `Store ${code} · New Arrivals` })),
    ])
    const unavailableOnly = '<main><h1>Following</h1><a href="/store/home?store_code=4636421711">Unavailable store</a></main>'
    await expect(command.read({ ...browser(url, { ...fixtures, [url]: unavailableOnly }), sessionFetch }))
      .rejects.toThrow('did not return verified updates')
    const unrelated = html.replace('</main>', '<h2>Recommended Stores</h2></main>')
    await expect(command.read({ ...browser(url, { ...fixtures, [url]: unrelated }), sessionFetch })).rejects.toThrow('followed stores were unavailable')
    sessionFetch.mockResolvedValueOnce(actor('12345')).mockResolvedValueOnce(actor('67890'))
    await expect(command.read({ ...browser(url, fixtures), sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})
