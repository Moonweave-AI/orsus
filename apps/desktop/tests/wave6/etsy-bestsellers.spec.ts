/** Editorial headings alone never qualify Etsy feature candidates as popular listings. */
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { etsyBestsellerFeed } from '../../src/feed-sources/wave6/etsy-bestsellers.ts'
import { etsyConsumerFeeds } from '../../src/feed-sources/wave4/d11-etsy.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.etsy.com'
const feature = origin + '/featured/bestsellers'
const link = (id: string) => `<a data-listing-id="${id}" data-listing-link href="/listing/${id}/fixture" title="Fixture">Fixture</a>`
const featureHtml = `<link rel="canonical" href="${feature}"><body data-region="US"><main><h1>Bestsellers</h1>
  <div class="finds-content--collage"><h2>Bestseller badge-worthy</h2><div>${link('123456')}${link('234567')}</div></div></main></body>`
const badge = '<div><span>Bestseller</span><span>This item has had a high sales volume over the past 6 months.</span></div>'
function listing(id: string, label: string, prose = 'Full listing description') {
  return `<link rel="canonical" href="${origin}/listing/${id}/fixture"><body data-region="US"><main>${label}
    <h1>Listing ${id}</h1><div id="listing-description-text">${prose}</div></main></body>`
}

async function run<T>(pages: Record<string, string>, task: (page: ReturnType<typeof feedPageFixture>) => Promise<T>) {
  let dom: JSDOM | undefined
  const page = feedPageFixture({
    goto: async (url: string) => {
      const html = pages[url]
      if (!html) throw new Error('Unexpected test listing request')
      dom?.window.close()
      dom = new JSDOM(html, { url, runScripts: 'outside-only' })
    },
    evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) => {
      if (!dom) throw new Error('Missing test document')
      return dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`)
    },
  })
  try { return await task(page) } finally { dom?.window.close() }
}

it('retains only same-ID listings with the actual sales badge and keeps exact description reads', async () => {
  const command = etsyBestsellerFeed.commands.F4
  const detail = etsyConsumerFeeds.detail?.command
  if (command?.driver !== 'local' || detail?.driver !== 'local') throw new Error('Missing Etsy readers')
  const pages = { [feature]: featureHtml,
    [origin + '/listing/123456']: listing('123456', '', 'Bestseller badge-worthy editorial choice'),
    [origin + '/listing/234567']: listing('234567', badge),
  }
  const summary: unknown = expect.stringContaining('badge-confirmed feature subset')
  await expect(run(pages, page => command.read({ page, args: {}, fetch }))).resolves.toMatchObject([
    { id: '234567', title: 'Listing 234567', url: origin + '/listing/234567/fixture', content: 'Full listing description',
      summary },
  ])
  await expect(run(pages, page => detail.read({ page, args: { id: '234567' }, fetch }))).resolves.toMatchObject([
    { id: '234567', content: 'Full listing description' },
  ])
})

it('rejects editorial-only results, seller-copied labels, redirects, and challenges', async () => {
  const command = etsyBestsellerFeed.commands.F4
  if (command?.driver !== 'local') throw new Error('Missing Etsy reader')
  const baseline = { [feature]: featureHtml,
    [origin + '/listing/123456']: listing('123456', '', badge),
    [origin + '/listing/234567']: listing('234567', '', badge),
  }
  await expect(run(baseline, page => command.read({ page, args: {}, fetch }))).rejects.toThrow('no badge-confirmed')
  await expect(run({ ...baseline, [origin + '/listing/123456']: listing('654321', badge) },
    page => command.read({ page, args: {}, fetch }))).rejects.toThrow('different listing')
  await expect(run({ ...baseline, [origin + '/listing/123456']: '<html><title>etsy.com</title>Verify access</html>' },
    page => command.read({ page, args: {}, fetch }))).rejects.toThrow('different listing')
})
