import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { openCliFeedDescriptors, readOpenCliFeed, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function containing(value: string): unknown {
  return expect.stringContaining(value)
}

const trustpilot = 'https://www.trustpilot.com'
const etsy = 'https://www.etsy.com'
const profile = `${trustpilot}/review/example.com`
const reviewId = '6aedab34363eabc43781ef68'
const review = { id: reviewId, filtered: false, isPending: false, title: 'A public review', text: 'The whole review.',
  rating: 4, dates: { publishedDate: '2026-11-04T12:25:56.000Z' },
  reply: { message: 'Our public reply.', publishedDate: '2026-11-05T12:25:56.000Z', updatedDate: '2026-11-06T12:25:56.000Z' } }

async function usePage<T>(url: string, html: string, run: (page: ReturnType<typeof feedPageFixture>) => Promise<T>) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' })
  try {
    return await run(feedPageFixture({
      goto: async (destination: string) => { expect(destination).toBe(url) },
      evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
        dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
    }))
  } finally { dom.window.close() }
}

function source(name: string) {
  const descriptor = openCliFeedDescriptors.find(entry => entry.sourceName === name)
  if (!descriptor) throw new Error('Missing feed descriptor')
  return descriptor
}

function state(page: string, query: object, pageProps: object, canonical?: string) {
  return `${canonical ? `<link rel="canonical" href="${canonical}">` : ''}<script type="application/json" id="__NEXT_DATA__">${JSON.stringify({
    page, query, props: { pageProps },
  })}</script>`
}

it('separates Trustpilot public review threads and reply activity and opens the exact review', async () => {
  const trust = source('Trustpilot')
  const props = {
    businessUnit: { identifyingName: 'example.com' },
    filters: { pagination: { currentPage: 1 }, selected: { sort: 'recency' } },
    reviews: [review],
    aiSummaryReviews: [{ ...review, id: '6aedab34363eabc43781ef69', title: 'Unrelated review' }],
  }
  const html = state('/review/[businessUnit]', { businessUnit: 'example.com' }, props, profile)
  for (const [flow, publishedAt] of [['F3', review.dates.publishedDate], ['F5', review.reply.updatedDate]] as const) {
    await expect(usePage(profile, html, page => readOpenCliFeed(trust, flow, page, 20, 65536, profile))).resolves.toMatchObject([
      { id: reviewId, publishedAt, content: { format: 'text', text: containing('Our public reply.') } },
    ])
  }
  const wrong = state('/review/[businessUnit]', { businessUnit: 'another.example' }, props, profile)
  await expect(usePage(profile, wrong, page => readOpenCliFeed(trust, 'F3', page, 20, 65536, profile))).rejects.toThrow('another business')
  if (!trust.detail) throw new Error('Missing Trustpilot review detail')
  const detailUrl = `${trustpilot}/reviews/${reviewId}`
  const detailHtml = state('/reviews/[review]', { review: reviewId }, { review })
  const detail = trust.detail.command
  await expect(usePage(detailUrl, detailHtml, page => runFeedCommand(trust, detail, page, 20, 65536, reviewId)))
    .resolves.toMatchObject([{ id: reviewId, url: detailUrl, content: { text: containing('The whole review.') } }])
})

it('preserves Trustpilot’s native country and category order by review count', async () => {
  const trust = source('Trustpilot')
  const categoryId = 'money_transfer_service'
  const url = `${trustpilot}/categories/${categoryId}?country=GB&sort=reviews_count`
  const first = { businessUnitId: 'aaaaaaaaaaaaaaaaaaaaaaaa', displayName: 'First', identifyingName: 'first.example', numberOfReviews: 321 }
  const second = { businessUnitId: 'bbbbbbbbbbbbbbbbbbbbbbbb', displayName: 'Second', identifyingName: 'second.example', numberOfReviews: 156 }
  const query = { categoryId, country: 'GB' }
  const categories = { currentCategory: { categoryId, displayName: 'Money Transfer Service' } }
  const collect = (sort: string, businesses: object[]) => usePage(url, state('/categories/[categoryId]', query,
    { filters: { sort, country: 'GB' }, categories, businessUnits: { businesses } }),
  page => readOpenCliFeed(trust, 'F4', page, 20, 65536, 'GB/money_transfer_service'))
  await expect(collect('reviews_count', [first, second])).resolves.toMatchObject([
    { title: 'First', summary: containing('321 reviews') },
    { title: 'Second', summary: containing('156 reviews') },
  ])
  await expect(collect('most_relevant', [first, second])).rejects.toThrow('review-count order')
  await expect(collect('reviews_count', [second, first])).rejects.toThrow('company order')
})

it('reads only badge-confirmed Etsy feature listings and the selected shop’s recent listings', async () => {
  const descriptor = source('Etsy')
  const listing = (id: string, title: string) => `<a data-listing-id="${id}" data-listing-link href="/listing/${id}/fixture" title="${title}">Item</a>`
  const featured = `${etsy}/featured/bestsellers`
  const html = `<link rel="canonical" href="${featured}"><body data-region="US"><main><h1>Bestsellers</h1>
    <div class="finds-content--collage"><h2>Bestseller badge-worthy</h2><div>${listing('123456', 'A bestseller')}</div>
    <h2>Another feature</h2><div>${listing('654321', 'Unrelated')}</div></div></main></body>`
  const readPopular = async (label: string) => {
    let dom: JSDOM | undefined
    const page = feedPageFixture({
      goto: async (url: string) => {
        dom?.window.close()
        const listing = `${etsy}/listing/123456`
        if (url !== featured && url !== listing) throw new Error('Unexpected Etsy fixture request')
        dom = new JSDOM(url === featured ? html : `<link rel="canonical" href="${listing}"><body data-region="US">
          <main>${label}<h1>A bestseller</h1><div id="listing-description-text">Exact listing description</div></main></body>`,
        { url, runScripts: 'outside-only' })
      },
      evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) => {
        if (!dom) throw new Error('Missing Etsy fixture document')
        return dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`)
      },
    })
    try { return await readOpenCliFeed(descriptor, 'F4', page, 20, 65536) } finally { dom?.window.close() }
  }
  await expect(readPopular('<div><span>Bestseller</span><span>This item has had a high sales volume over the past 6 months.</span></div>'))
    .resolves.toMatchObject([{ id: '123456', title: 'A bestseller', summary: containing('badge-confirmed feature subset'),
      content: { text: 'Exact listing description' } }])
  await expect(readPopular('<span>Bestseller badge-worthy</span>')).rejects.toThrow('no badge-confirmed')
  const shop = `${etsy}/shop/FixtureShop`
  const shopUrl = shop + '?sort_order=date_desc'
  const shopHtml = `<link rel="canonical" href="${shop}"><main>${listing('654321', 'Unrelated')}
    <div id="sh-wider-items"><button role="menuitemradio" data-sort-param="date_desc" aria-checked="true">Most Recent</button>
    ${listing('234567', 'New listing')}</div></main>`
  const collect = (body: string) => usePage(shopUrl, body, page => readOpenCliFeed(descriptor, 'F5', page, 20, 65536, shop))
  await expect(collect(shopHtml)).resolves.toMatchObject([{ id: '234567', title: 'New listing', summary: 'FixtureShop · Most Recent' }])
  await expect(collect(shopHtml.replace('aria-checked="true"', 'aria-checked="false"'))).rejects.toThrow('Most Recent')
  await expect(collect(shopHtml.replace('/shop/FixtureShop', '/shop/OtherShop'))).rejects.toThrow('another listing collection')
})

it('collects the selected Google Maps review preview and keeps collapsed review text marked as partial', async () => {
  const descriptor = source('Google Maps商家')
  const input = '18446744073709551615'
  const address = 'https://www.google.com/maps/place/Example/data=!1s0x1:0xffffffffffffffff!3d41'
  const reviewId = 'fixtureReviewABC1234'
  const dom = new JSDOM(`<main role="main"><h1>Example place</h1><div aria-label="Reviewer" data-review-id="${reviewId}">
    <span role="img" aria-label="5 stars"></span><div class="MyEned"><span class="wiI7pd">A short review…</span>
    <button jsaction="pane.review.expandReview" aria-expanded="false">More</button></div>
    <div class="CDe7pd"><span class="fontTitleSmall">Response from the owner</span><div class="wiI7pd">Full response.</div></div>
    </div></main>`, { url: address, runScripts: 'outside-only' })
  const page = feedPageFixture({
    goto: async (destination: string) => { expect(destination).toMatch(/^https:\/\/www\.google\.com\/maps\?cid=\d+&hl=en$/) },
    wait: async ({ selector }: { selector: string }) => { expect(dom.window.document.querySelector(selector)).not.toBeNull() },
    evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
      dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  try {
    await expect(readOpenCliFeed(descriptor, 'F3', page, 20, 65536, `https://maps.google.com/maps?cid=${input}`)).resolves.toEqual([{
      id: `review:${input}:${reviewId}`, title: 'Example place · Reviewer', url: `https://www.google.com/maps?cid=${input}`,
      summary: '5 stars · Owner replied', content: { format: 'text', text: 'A short review…\n\nResponse from the owner\nFull response.', truncated: true },
    }])
    await expect(readOpenCliFeed(descriptor, 'F3', page, 20, 65536, '42')).rejects.toThrow('another place')
    await expect(readOpenCliFeed(descriptor, 'F3', page, 20, 65536, '18446744073709551616')).rejects.toThrow('place CID')
  } finally { dom.window.close() }
})

it('reads public Google Business Profile owner posts for the place identified by the share link', async () => {
  const descriptor = source('Google Maps商家')
  const share = 'https://posts.gle/KkWMvS'
  const location = 'https://www.google.com/search?ludocid=42&lpsid=selected'
  const feature = '0x1:0x2a'
  const listItem = (id: string) => `<div role="listitem"><div data-post-id="${id}" data-feature-id="${feature}">
    <span role="button" id="open-${id}">Open</span></div></div>`
  const article = (id: string, text: string, date: string) => `<article data-post-id="${id}" data-feature-id="${feature}">
    <div class="LHVjrc">Example Business</div><div class="aYexud">${date}</div>
    <div class="ILesAc"><span class="A5yTVb">${text}</span><span role="button" jsname="WUPT1e">More</span></div></article>`
  const html = `<div role="list" aria-label="Latest from the owner" data-feature-id="${feature}">
      ${listItem('12345')}${listItem('67890')}</div>
    <div role="dialog" style="display: none"><div role="heading">Updates</div>
      ${article('12345', 'An abbreviated announcement…', 'Oct 27, 2026')}
      ${article('67890', 'A second announcement…', '4 days ago')}
      ${article('54321', 'Unrelated to the selected list.', 'Oct 26, 2026')}</div>`
  const collect = async (body: string, finalUrl = location, input = share) => {
    const dom = new JSDOM(body, { url: finalUrl, runScripts: 'outside-only' })
    const doc = dom.window.document
    doc.querySelector('#open-12345')?.addEventListener('click', () => doc.querySelector('[role="dialog"]')?.removeAttribute('style'))
    const firstBody = doc.querySelector('article[data-post-id="12345"] .A5yTVb')
    const more = doc.querySelector<HTMLElement>('article[data-post-id="12345"] [jsname="WUPT1e"]')
    more?.addEventListener('click', () => {
      if (firstBody) firstBody.textContent = 'The complete announcement.'
      more.style.display = 'none'
    })
    const page = feedPageFixture({
      goto: async (destination: string) => { expect(destination).toBe(share) },
      wait: async (options: number | { selector: string }) => {
        if (typeof options !== 'number') expect(doc.querySelector(options.selector)).not.toBeNull()
      },
      evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
        dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
    })
    try { return await readOpenCliFeed(descriptor, 'F5', page, 20, 65536, input) }
    finally { dom.window.close() }
  }
  await expect(collect(html)).resolves.toEqual([
    { id: 'post:42:12345', title: 'The complete announcement.', summary: 'Example Business · Oct 27, 2026', publishedAt: '2026-10-27',
      content: { format: 'text', text: 'The complete announcement.' } },
    { id: 'post:42:67890', title: 'A second announcement…', summary: 'Example Business · 4 days ago',
      content: { format: 'text', text: 'A second announcement…', truncated: true } },
  ])
  await expect(collect(html, location, `${share}?g_st=icImageImage`)).resolves.toHaveLength(2)
  await expect(collect(html, location.replace('42', '43'))).rejects.toThrow('shared business')
  const foreignPost = html.replace(`<article data-post-id="67890" data-feature-id="${feature}"`, '<article data-post-id="67890" data-feature-id="0x1:0x2b"')
  await expect(collect(foreignPost)).rejects.toThrow('different business')
  await expect(collect(html, location, 'https://example.test/KkWMvS')).rejects.toThrow()
})
