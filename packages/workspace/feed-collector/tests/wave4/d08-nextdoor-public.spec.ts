/** Selection and content verification using Nextdoor's public page data. */
import { expect, it, vi } from 'vitest'
import { nextdoorPublicInputs as adapter } from '../../src/platform-batches/wave4/d08-nextdoor-public.ts'
import { nativeFeedDetailRoutes } from '../../src/public-api.ts'

const ORIGIN = 'https://nextdoor.com'
const HOOD = new URL('/neighborhood/lorelei--menlo-park--ca/', ORIGIN)
const CITY = new URL('/city/whittier--ca/', ORIGIN)
const AGENCY = new URL('/agency-detail/ca/whittier/whittier-police-department/', ORIGIN)
const item = { __typename: 'SeoPost', authorNeighborhood: 'Lorelei', body: 'Nextdoor conversation.\nMore details.',
  creationDate: '2026-11-04T23:23:46.795Z', link: `${ORIGIN}/p/abcd_EFGH5678?view=detail` }

function html(page: string, query: object, apolloState: object) {
  const state = { page, query, props: { pageProps: { apolloState } } }
  return new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(state)}</script>`, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}

it('accepts only the flow-specific Nextdoor resource paths', () => {
  expect(adapter.resolve(HOOD.href, 'F3')?.href).toBe(HOOD.href)
  expect(adapter.resolve(CITY.href, 'F4')?.href).toBe(CITY.href)
  expect(adapter.resolve(AGENCY.href, 'F5')?.href).toBe(AGENCY.href)
  expect(adapter.resolve(CITY.href, 'F3')).toBeUndefined()
  expect(adapter.resolve(HOOD.href.replace('nextdoor.com', 'nextdoor.com.evil.test'), 'F3')).toBeUndefined()
  expect(adapter.resolve(HOOD.href + '?next=/login/', 'F3')).toBeUndefined()
})

it('keeps neighborhood conversations scoped to the exact public neighborhood', async () => {
  const neighborhood = { __typename: 'Neighborhood', id: 'neighborhood_1', shortName: 'Lorelei', slug: 'lorelei', city: 'Menlo Park', state: 'CA' }
  const root = { __typename: 'SeoNeighborhood', neighborhood: { __ref: 'Neighborhood:neighborhood_1' }, trendingPosts: [
    { ...item, authorNeighborhood: 'Nearby only' }, item,
  ] }
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => html('/neighborhood/[neighborhood]',
    { neighborhood: 'lorelei--menlo-park--ca' }, { ROOT_QUERY: { 'seoNeighborhood({"state":"ca"})': root }, 'Neighborhood:neighborhood_1': neighborhood }))
  await expect(adapter.readFixed!(HOOD, fetcher)).resolves.toEqual([{
    id: 'abcd_EFGH5678', url: `${ORIGIN}/p/abcd_EFGH5678/`, title: 'Nextdoor conversation.', publishedAt: item.creationDate,
    content: { text: item.body, format: 'text' },
  }])
  expect(fetcher).toHaveBeenCalledWith(HOOD, { headers: { accept: 'text/html' } })
})

it('preserves the public city trending order and rejects a different city', async () => {
  const city = { __typename: 'SeoCity', id: 'city_12967', name: 'Whittier', state: 'CA', trendingPosts: [
    { ...item, link: `${ORIGIN}/p/later0000`, creationDate: '2026-10-01T00:00:00.000Z' }, item,
  ] }
  const load = (name: string) => html('/city/[city__state]', { city__state: 'whittier--ca' },
    { ROOT_QUERY: { 'seoCity({"state":"ca"})': { __ref: 'SeoCity:city_12967' } }, 'SeoCity:city_12967': { ...city, name } })
  const result = await adapter.readFixed!(CITY, async () => load('Whittier'))
  expect(result.map(row => row.id)).toEqual(['later0000', 'abcd_EFGH5678'])
  await expect(adapter.readFixed!(CITY, async () => load('Somewhere else'))).rejects.toThrow('city scope')
})

it('binds agency updates to the exact agency and checks each author and post link', async () => {
  const root = { __typename: 'SeoAgencyDetail', agencyV2: { __ref: 'SeoAgencyV2:agency_652558' },
    postsV2: [{ __typename: 'SeoAgencyPost', link: '/agency-post/ca/whittier/whittier-police-department/example-99/', post: { __ref: 'Post:post_99' } }] }
  const post = { __typename: 'Post', id: 'post_99', body: 'Agency update text.', subject: 'Agency update',
    createdAt: { epochMillis: '1762344700300' } }
  const load = (page: string) => html('/agency-detail/[state]/[city]/[agency_slug]', {
    state: 'ca', city: 'whittier', agency_slug: 'whittier-police-department',
  }, {
    ROOT_QUERY: { 'seoAgencyDetail({"offset":0})': root },
    'SeoAgencyV2:agency_652558': { __typename: 'SeoAgencyV2', id: 'agency_652558', link: 'whittier-police-department' },
    'Post:post_99': { ...post, author: { authorType: 'CITY_AGENCY', page: { __ref: page } } },
  })
  const result = await adapter.readFixed!(AGENCY, async () => load('MunicipalPage:page_652558'))
  expect(result).toMatchObject([{ id: '99', content: { text: 'Agency update text.' } }])
  await expect(adapter.readFixed!(AGENCY, async () => load('MunicipalPage:page_000000'))).rejects.toThrow('post author')
  await expect(adapter.readFixed!(AGENCY, async () => new Response('<title>Login - Nextdoor</title>', {
    headers: { 'content-type': 'text/html' },
  }))).rejects.toThrow('public page unavailable')
})

it('opens the retained public post and rejects a different share, post ID, or response field', async () => {
  const detail = nativeFeedDetailRoutes.find(route => route.sourceName === 'Nextdoor' && route.instance !== true)
  if (!detail || detail.instance) throw new Error('Missing Nextdoor public detail')
  const retained = { id: 'post_99', title: 'Example', url: `${ORIGIN}/p/abcd_EFGH5678/` }
  const post = { __typename: 'Post', id: 'post_99', body: 'First paragraph.\n\nSecond paragraph.' }
  const load = async (share: string, postField: string) => (html('/p/[share_id]', { share_id: share }, {
    ROOT_QUERY: { [postField]: { __typename: 'FeedItemPost', post: { __ref: 'Post:post_99' } } },
    'Post:post_99': post,
  })).text()
  const field = 'feedItem({"feedItemId":"sharedPost_abcd_EFGH5678","feedItemQueryType":"POST"})'
  expect(detail.resolve(retained, 'F3')?.href).toBe(retained.url)
  expect(detail.resolve({ ...retained, url: 'https://outside.test/p/abcd_EFGH5678/' }, 'F3')).toBeUndefined()
  const page = await load('abcd_EFGH5678', field)
  expect(detail.parse(page, retained)).toEqual({ text: post.body, format: 'text' })
  expect(detail.parse(page, { ...retained, id: 'post_100' })).toBeUndefined()
  expect(detail.parse(await load('a_different_post', field), retained)).toBeUndefined()
  expect(detail.parse(await load('abcd_EFGH5678', field.replace('sharedPost_abcd', 'sharedPost_zzzz')), retained)).toBeUndefined()
})

it('selects only the business’s own activity and accepts its explicit empty feed', async () => {
  const slug = 'nine-lives-redwood-city-ca'
  const business = adapter.resolve(`${ORIGIN}/pages/${slug}/`, 'F5')!
  const activity = `orgPagesFeed({"orgPagesFeedArgs":{"businessSlug":"${slug}","limitResponsesTo":"FeedItemOrgPagesActivity"}})`
  const record = { __typename: 'FeedItemPost', contentId: '99', post: { __ref: 'Post:post_99' } }
  const load = (id: string, rows: object[] = [record]) => html('/pages/[business]', { business: slug }, {
    ROOT_QUERY: {
      [`entityPage({"entityPageArgs":{"urlSlug":"${slug}"}})`]: { __ref: 'EntityPage:entity_12' },
      [activity]: { __typename: 'OrgPagesFeed', feedItems: [{ __typename: 'FeedItemOrgPagesActivity',
        'activityFeed({"feedArgs":{"nextPage":"","pageSize":3}})': { __typename: 'Feed', feedItems: rows } }] },
    },
    'EntityPage:entity_12': { __typename: 'EntityPage', id: 'entity_12', urlSlug: slug },
    'Post:post_99': { __typename: 'Post', id: 'post_99', legacyPostId: '99', author: {
      __typename: 'EntityPageAuthor', page: { __ref: id },
    }, subject: 'Business post', body: 'Updates from the business.', createdAt: { epochMillis: '1762344700300' } },
  })
  expect(adapter.resolve(business.href, 'F3')).toBeUndefined()
  await expect(adapter.readFixed!(business, async () => load('EntityPage:entity_12'))).resolves.toEqual([{
    id: 'post_99', title: 'Business post', content: { text: 'Updates from the business.', format: 'text' },
    publishedAt: new Date(1762344700300).toISOString(),
  }])
  await expect(adapter.readFixed!(business, async () => load('EntityPage:entity_23'))).rejects.toThrow('business post')
  await expect(adapter.readFixed!(business, async () => load('EntityPage:entity_12', []))).resolves.toEqual([])
})
