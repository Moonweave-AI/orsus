/** Expedia's public campaign recommendation order and exact hotel association. */
import { describe, expect, it, vi } from 'vitest'
import { readExpediaFanRecommendations, resolveExpediaFanDestination } from '../../src/platform-batches/wave6/expedia-fan-recommendations.ts'

const destination = 'https://summerofsoccer.expedia.com/fan-experience/las-vegas'
const page = (ids: string[] = ['140596', '41245']) => `<meta property="og:url" content="summerofsoccer.expedia.com/fan-experience/las-vegas"><h1>Las Vegas</h1>
  <section data-widget="hotel-listing/hotel-listing-root" data-title="Recommended stays" data-randomize-hotels="false"
  data-playlist='${JSON.stringify(ids.map(hotel => ({ hotel, videoId: 0 })))}'></section>`
const hotel = (id: string, name = id === '140596' ? 'Bellagio' : 'Luxor') => ({ id, name,
  url: `https://www.expedia.com/Hotel-Search?selected=${id}&startDate=2026-11-21&endDate=2026-11-22`, address: 'Las Vegas Blvd', city: 'Las Vegas', country: 'USA' })

function transport(html = page(), values: unknown[] = [hotel('41245'), hotel('140596')]) {
  return vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(html))
    .mockResolvedValueOnce(Response.json({ numberOfHotels: values.length, hotels: values }))
}

describe('Expedia public destination campaign recommendations', () => {
  it('retains native playlist order and metadata summary coverage', async () => {
    const fetcher = transport()
    const items = await readExpediaFanRecommendations(destination, fetcher)
    expect(items.map(item => item.id)).toEqual(['140596', '41245'])
    expect(items[0]?.title).toBe('Bellagio')
    expect(items[0]?.summary).toBe('Expedia E Studio sponsored destination recommendations · Las Vegas · Recommended stays · Las Vegas Blvd, Las Vegas, USA')
    expect(items.every(item => item.content === undefined)).toBe(true)
    expect(requestUrl(fetcher.mock.calls[1]?.[0])).toBe('https://hotel-listing.expedia.pulselive.com/hotellisting/hotels?ids=140596%2C41245&country=us&pos=expedia')
  })

  it('rejects another destination, an empty playlist and substituted hotels', async () => {
    expect(resolveExpediaFanDestination(destination)).toBeInstanceOf(URL)
    expect(resolveExpediaFanDestination('https://foreign.example/fan-experience/las-vegas')).toBeUndefined()
    expect(resolveExpediaFanDestination(destination + '?other=1')).toBeUndefined()
    await expect(readExpediaFanRecommendations(destination, transport(page().replace('content="summerofsoccer.expedia.com/fan-experience/las-vegas"', 'content="summerofsoccer.expedia.com/fan-experience/new-york"')))).rejects.toThrow('another campaign destination')
    await expect(readExpediaFanRecommendations(destination, transport(page([])))).rejects.toThrow('Invalid Expedia destination hotel playlist')
    await expect(readExpediaFanRecommendations(destination, transport(page(), [hotel('140596'), hotel('999')]))).rejects.toThrow('Invalid Expedia recommended hotel metadata')
    await expect(readExpediaFanRecommendations(destination, transport(page(), [hotel('140596')]))).rejects.toThrow('Incomplete Expedia Recommended stays metadata')
    await expect(readExpediaFanRecommendations(destination, transport(page(), [{ ...hotel('140596'), url: hotel('41245').url }, hotel('41245')]))).rejects.toThrow('Invalid Expedia recommended hotel metadata')
    await expect(readExpediaFanRecommendations(destination, vi.fn<typeof fetch>().mockResolvedValue(new Response('Bot or Not?', { status: 429 })))).rejects.toThrow('HTTP 429')
  })
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
