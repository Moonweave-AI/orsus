import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, readOpenCliFeed } from '../../src/feed-adapters.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.yelp.com'
const alias = 'fixture-steakhouse'
const url = `${origin}/biz/${alias}`
const businessId = 'businessIdentifier1234'
const postId = 'businessPostIdentity12'
const description = 'Join us for steak & eggs. Reservations are open.'
const post = { __typename: 'BusinessPost', encId: postId, headline: 'A new menu',
  description, created: { utcDateTime: '2026-04-12T22:04:49Z' } }

function cache(businessAlias: string, edges: object[], reviewCount = 2) {
  const script = {
    ROOT_QUERY: { [`business({"encid":"${businessId}"})`]: { __ref: `Business:${businessId}` } },
    [`Business:${businessId}`]: { __typename: 'Business', encid: businessId, alias: businessAlias, reviewCount,
      'nonDeletedPosts({"after":null,"first":30})': { __typename: 'BusinessPostConnection', edges },
    },
    [`BusinessPost:${postId}`]: post,
    'BusinessPost:unrelated': { ...post, headline: 'Another business' },
  }
  const encoded = JSON.stringify(script).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return `<script type="application/json" data-apollo-state><!--${encoded}--></script>`
}

const edge = { node: { __ref: `BusinessPost:${postId}` } }

async function collect(input: string, cacheHtml: string, canonical = url, actual = url, reviews = '') {
  const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'Yelp')
  if (!source) throw new Error('Missing Yelp descriptor')
  const dom = new JSDOM(`<link rel="canonical" href="${canonical}"><main><section aria-label="Updates From This Business"></section>
    <section aria-label="Reviews"><h5>Unrelated review</h5></section>${reviews}</main>${cacheHtml}`, { url: actual, runScripts: 'outside-only' })
  const goto = vi.fn(async (destination: string) => { expect(destination).toBe(url) })
  const page = feedPageFixture({
    goto,
    evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
      dom.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  try {
    return await readOpenCliFeed(source, 'F5', page, 30, 65_536, input)
  } finally {
    dom.window.close()
  }
}

it('reads the registered F5 business updates with complete text, distinct post IDs and no unrelated cache records', async () => {
  await expect(collect(url, cache(alias, [edge, edge]))).resolves.toEqual([{
    id: `post:${postId}`, title: post.headline, url, publishedAt: post.created.utcDateTime,
    content: { format: 'text', text: description },
  }])
})

it('distinguishes an empty business from a wrong business or a missing post record', async () => {
  await expect(collect(alias, cache(alias, []))).resolves.toEqual([])
  await expect(collect(alias, cache('another-business', [edge]))).rejects.toThrow('identify the selected business')
  await expect(collect(alias, cache(alias, [edge]), `${origin}/biz/another-business`)).rejects.toThrow('another business page')
  await expect(collect(alias, cache(alias, [edge]), url, `${origin}/biz/another-business`)).rejects.toThrow('another business page')
  await expect(collect(alias, cache(alias, [{ node: { __ref: 'BusinessPost:deletedmissingRecord12' } }]))).rejects.toThrow('invalid business update')
  await expect(collect('selected%2Fbusiness', cache(alias, []))).rejects.toThrow('Invalid Yelp business alias')
})

it('retains first-page customer reviews separately from business posts and preserves preview coverage', async () => {
  const review = (id: string, name: string, continuation = '') => `<li>
    <div role="region" aria-label="${name}"></div>
    <div><div><div role="img" aria-label="4 star rating"></div></div><span>Nov 1, 2026</span></div>
    <p><span lang="en">Service was kind.<br>Reservations were easy.</span></p>${continuation}
    <div data-testid="reactions-wrapper-${id}"></div></li>`
  const full = 'reviewIdentifier123456'
  const preview = 'reviewIdentifierABCDEF'
  const reviews = `<section aria-label="Recommended Reviews"><ul>${review(full, 'Mia R.')}
    ${review(preview, 'Teo K.', '<button>Read more</button>')}</ul></section>
    <section aria-label="Similar Businesses"><ul>${review(postId, 'Unrelated reviewer')}</ul></section>`
  await expect(collect(`reviews:${url}`, cache(alias, [edge]), url, url, reviews)).resolves.toEqual([
    { id: `review:${full}`, title: 'Mia R. · 4/5', url: `${url}?hrid=${full}`, publishedAt: '2026-11-01',
      content: { format: 'text', text: 'Service was kind.\nReservations were easy.' } },
    { id: `review:${preview}`, title: 'Teo K. · 4/5', url: `${url}?hrid=${preview}`, publishedAt: '2026-11-01',
      summary: 'Service was kind.\nReservations were easy.' },
  ])
  await expect(collect(`reviews:${alias}`, cache(alias, [], 0))).resolves.toEqual([])
  await expect(collect(`reviews:${alias}`, cache('another-business', []), url, url, reviews)).rejects.toThrow('identify the selected business')
})
