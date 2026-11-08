import { expect, it, vi } from 'vitest'
import { wave4D11Feeds } from '../../src/feed-sources/wave4/d11.ts'

const STORE = 'https://drinkolipop.com'
const PRODUCT = `${STORE}/products/vintage-cola`
const shopify = wave4D11Feeds.find(source => source.sourceName === 'Shopify商店生态')
const row = {
  id: 'gid://shopify/Product/1234', title: 'Vintage Cola', handle: 'vintage-cola', onlineStoreUrl: PRODUCT,
  publishedAt: '2026-09-01T01:01:00Z', updatedAt: '2026-11-01T02:02:00Z', description: 'A soda with botanical ingredients.',
}

function response(payload: object, origin = STORE) {
  return Response.json({ data: { shop: { name: 'OLIPOP', primaryDomain: { url: origin } }, ...payload } })
}

it('uses separate public Storefront sort keys and omits products without a storefront URL', async () => {
  const commands = shopify?.commands
  if (commands?.F2?.driver !== 'local' || commands.F4?.driver !== 'local' || commands.F5?.driver !== 'local') throw new Error('Missing storefront readers')
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => response({ products: { nodes: [
    { ...row, onlineStoreUrl: null }, row,
  ] } }))
  const context = { fetch, page: null, args: { store: STORE } }
  await expect(commands.F2.read(context)).resolves.toMatchObject([{
    id: 'drinkolipop.com:1234', url: PRODUCT, publishedAt: '2026-11-01T02:02:00.000Z', summary: 'Cantilune store subscription · OLIPOP',
  }])
  await expect(commands.F5.read(context)).resolves.toMatchObject([{
    url: PRODUCT, publishedAt: '2026-11-01T02:02:00.000Z', summary: 'OLIPOP product updates',
  }])
  await expect(commands.F4.read(context)).resolves.toMatchObject([{
    url: PRODUCT, publishedAt: '2026-09-01T01:01:00.000Z', summary: '#2 · OLIPOP best sellers',
  }])
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(Array(3).fill(`${STORE}/api/2026-07/graphql.json`))
  const expectedText1: unknown = expect.stringContaining('sortKey: UPDATED_AT, reverse: true')
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: expectedText1 })
  const expectedText2: unknown = expect.stringContaining('sortKey: BEST_SELLING')
  expect(fetch.mock.calls[2]?.[1]).toMatchObject({ method: 'POST', body: expectedText2 })
  await expect(commands.F4.read({ ...context, args: { store: 'https://other.example' } })).rejects.toThrow('Unsupported Shopify store')
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('reads the exact product description and rejects wrong storefront and product identities', async () => {
  const command = shopify?.detail?.command
  if (command?.driver !== 'local') throw new Error('Missing product detail reader')
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(response({ product: row }))
    .mockResolvedValueOnce(response({ product: row }, 'https://shop.bombas.com'))
    .mockResolvedValueOnce(response({ product: { ...row, handle: 'other', onlineStoreUrl: `${STORE}/products/other` } }))
    .mockResolvedValueOnce(Response.json({ errors: [{ message: 'Partial upstream failure' }], data: { product: row } }))
  const context = { fetch, page: null, args: { product: PRODUCT } }
  await expect(command.read(context)).resolves.toMatchObject([{ url: PRODUCT, content: row.description }])
  expect(fetch.mock.calls[0]?.[1]?.body).toContain('"variables":{"handle":"vintage-cola"}')
  await expect(command.read(context)).rejects.toThrow('Invalid Shopify storefront identity')
  await expect(command.read(context)).rejects.toThrow('Shopify returned another product')
  await expect(command.read(context)).rejects.toThrow('Invalid Shopify storefront identity')
})

it('sends storefront search terms as GraphQL variables to the selected shop', async () => {
  const command = shopify?.search?.command
  if (command?.driver !== 'local') throw new Error('Missing storefront search')
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => response({ search: { nodes: [row, row] } }))
  await expect(command.read({ page: null, args: { search: `${STORE} cola & lime` }, fetch })).resolves.toEqual([{
    id: 'drinkolipop.com:1234', title: 'Vintage Cola', url: PRODUCT, summary: 'OLIPOP product search',
  }])
  expect(fetch.mock.calls[0]?.[0]).toBe(`${STORE}/api/2026-07/graphql.json`)
  expect(fetch.mock.calls[0]?.[1]?.body).toContain('"variables":{"term":"cola & lime"}')
  await expect(command.read({ page: null, args: { search: 'https://other.example cola' }, fetch })).rejects.toThrow('Unsupported Shopify store')
  expect(fetch).toHaveBeenCalledTimes(1)
})
