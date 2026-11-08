import { describe, expect, it, vi } from 'vitest'
import { nativeFeedDetailRoutes } from '../src/public-api.ts'
import { routes } from '../src/routes.ts'
import { pinterestDetail, pinterestTrending } from '../src/routes/pinterest-native.ts'

const featured = '/ads/v4/trends/topics/featured/US/SAVE'

function featuredResponse(endpoint = 'get_featured_topics_handler'): Response {
  return Response.json({
    resource: { name: 'ApiResource', options: { url: featured } },
    resource_response: { status: 'success', endpoint_name: endpoint, data: [
      { is_published: true, name: 'First trend', pins: [{ id: '20' }, { id: '10' }] },
      { is_published: false, name: 'Draft', pins: [{ id: '40' }] },
      { is_published: true, name: 'Second trend', pins: [{ id: '20' }, { id: '30' }] },
    ] },
  })
}

describe('Pinterest Trends', () => {
  it('collects actual Pins in the published native trend order', async () => {
    expect(routes.find(route => route.sourceName === 'Pinterest' && route.flow === 'F4')).toBe(pinterestTrending)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(featuredResponse())
    const items = await pinterestTrending.read!.collect(fetcher)
    expect(items).toEqual([
      { id: '20', title: 'First trend', url: 'https://www.pinterest.com/pin/20/' },
      { id: '10', title: 'First trend', url: 'https://www.pinterest.com/pin/10/' },
      { id: '30', title: 'Second trend', url: 'https://www.pinterest.com/pin/30/' },
    ])
    const [url, request] = fetcher.mock.calls[0]!
    expect(new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).origin).toBe('https://trends.pinterest.com')
    expect(request?.headers).toMatchObject({ 'x-pinterest-pws-handler': 'trends/index.js' })
    fetcher.mockResolvedValueOnce(featuredResponse('other_collection'))
    await expect(pinterestTrending.read!.collect(fetcher)).rejects.toThrow('Invalid Pinterest featured trends')
  })

  it('opens the exact SSR Pin when the SEO canonical URL points to a different Pin', () => {
    expect(nativeFeedDetailRoutes).toContain(pinterestDetail)
    const item = { id: '20', title: 'First trend', url: 'https://www.pinterest.com/pin/20/' }
    expect(pinterestDetail.resolve(item, 'F4')?.href).toBe(item.url)
    expect(pinterestDetail.resolve({ ...item, url: 'https://www.pinterest.com/pin/21/' }, 'F4')).toBeUndefined()
    const request = encodeURIComponent(JSON.stringify({ variables: { pinId: '20' } }))
    const html = (entityId: string) => `<meta property="og:url" content="https://www.pinterest.com/pin/21/">
      <script data-relay-completed-request="true">window.__PWS_RELAY_REGISTER_COMPLETED_REQUEST__("${request}", ${JSON.stringify({
        data: { v3GetPinQueryv2: { __typename: 'PinResponse', data: { __typename: 'Pin', entityId, description: 'Native Pin text' } } },
      })});</script>`
    expect(pinterestDetail.parse(html('20'), item)).toEqual({ format: 'text', text: 'Native Pin text' })
    expect(pinterestDetail.parse(html('21'), item)).toBeUndefined()
  })
})
