import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { feeds } from '../../src/feed-sources/wave1/a15.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.ebay.com'
const listingUrl = origin + '/itm/257838501216'
const source = feeds.find(item => item.sourceName === 'Ebay')
const seller = source?.commands.F5
const detail = source?.detail?.command
if (seller?.driver !== 'local' || detail?.driver !== 'local') throw new Error('Missing the eBay website readers')

function browser(load: (url: string) => { html: string; url?: string }) {
  const goto = vi.fn(async (url: string) => {
    const page = load(url)
    const { window } = new JSDOM(page.html, { url: page.url ?? url })
    vi.stubGlobal('location', window.location)
    vi.stubGlobal('document', window.document)
    vi.stubGlobal('Element', window.Element)
  })
  const page = feedPageFixture({ goto, evaluate: async <Input, Output>(fn: (value: Input) => Output, value: Input) => fn(value) })
  const fetch: typeof globalThis.fetch = vi.fn(async () => { throw new Error('Unexpected non-browser request') })
  return { goto, page, fetch }
}

function card(owner: string, href: string, name: string) {
  return `<li class="s-card"><a class="s-card__link" href="${href}"><div class="s-card__title">
      <span class="LIGHT_HIGHLIGHT">New Listing</span>${name}<span class="clipped">opens in another tab</span>
    </div></a><span class="s-card__price">$19.00</span>
    <span class="s-card__subtitle">Pre-Owned</span><span class="s-card__seller-info-text">${owner} 97.4% positive (1.4K)</span></li>`
}

afterEach(() => vi.unstubAllGlobals())

it('reads exact seller listings in native order and excludes other sellers, alternate suggestions and duplicate items', async () => {
  const context = browser(() => ({ html: `<ul class="srp-results">
    ${card('sellerresource-other', '/itm/267834858126', 'Unrelated seller')}
    ${card('sellerresource', '/itm/golf-polo/257838501216?source=fixture', 'Blue golf polo')}
    ${card('sellerresource', '/itm/257838501216', 'Duplicate')}
    ${card('sellerresource', '/itm/267834852375', 'Running shorts')}
    <li class="srp-river-answer--REWRITE_START">Similar results</li>
    ${card('sellerresource', '/itm/267834858126', 'Alternative recommendation')}
  </ul>` }))
  await expect(seller.read({ ...context, args: { seller: 'SellerResource/181149' } })).resolves.toMatchObject([
    { id: '257838501216', title: 'Blue golf polo', url: listingUrl,
      summary: 'eBay US · sellerresource · Newly listed · $19.00 · Pre-Owned' },
    { id: '267834852375', title: 'Running shorts' },
  ])
  expect(context.goto).toHaveBeenCalledWith(origin + '/sch/i.html?_ssn=sellerresource&_sop=10&_dmd=1&_sacat=181149')
})

it('rejects a changed seller, sort order or challenge instead of retaining empty successful results', async () => {
  const html = `<ul class="srp-results">${card('sellerresource', listingUrl, 'Polo')}</ul>`
  const changed = browser(url => ({ html, url: url.replace('_sop=10', '_sop=12') }))
  await expect(seller.read({ ...changed, args: { seller: 'sellerresource' } })).rejects.toThrow('another seller or search order')
  const verification = (ru: string) => origin + '/splashui/captcha?' + new URLSearchParams({
    ap: '1', appName: 'ebay', ru, iid: 'fixture', iim: 'fixture', iia: 'fixture', iiz: 'fixture',
  }).toString()
  const challenge = browser(url => ({ html: '<title>Security Measure | eBay</title>', url: verification(url) }))
  await expect(seller.read({ ...challenge, args: { seller: 'sellerresource' } })).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  const wrongCallback = browser(() => ({ html: '<title>Security Measure | eBay</title>', url: verification(origin + '/mye/myebay/watchlist') }))
  await expect(seller.read({ ...wrongCallback, args: { seller: 'sellerresource' } })).rejects.toThrow('verification for another page')
  const error = browser(() => ({ html: '<title>Error Page | eBay</title>' }))
  await expect(seller.read({ ...error, args: { seller: 'sellerresource' } })).rejects.toThrow('seller listings are unavailable')
})

it('reads the exact retained item description and rejects untrusted or wrong item frames', async () => {
  const frameUrl = 'https://itm.ebaydesc.com/itmdesc/257838501216?domain=ebay.com&seller=sellerresource'
  const listing = (frame: string) => `<h1>Blue golf polo</h1><iframe src="${frame.replaceAll('&', '&amp;')}"></iframe>`
  const description = '<div data-testid="x-item-description-child">The seller describes a blue shirt.</div>'
  const context = browser(url => ({ html: url === listingUrl ? listing(frameUrl) : description }))
  await expect(detail.read({ ...context, args: { id: '257838501216' } })).resolves.toEqual([
    { id: '257838501216', title: 'Blue golf polo', url: listingUrl, content: 'The seller describes a blue shirt.' },
  ])
  expect(context.goto.mock.calls).toEqual([[listingUrl], [frameUrl]])
  for (const otherFrame of [frameUrl.replace('257838501216', '267834852375'), frameUrl.replace('itm.ebaydesc.com', 'itm.ebaydesc.com.other.example')]) {
    const mismatch = browser(() => ({ html: listing(otherFrame) }))
    await expect(detail.read({ ...mismatch, args: { id: '257838501216' } })).rejects.toThrow('description is unavailable')
    expect(mismatch.goto.mock.calls).toEqual([[listingUrl]])
  }
})
