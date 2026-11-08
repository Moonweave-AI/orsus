import { describe, expect, it } from 'vitest'
import { wave4D11CommerceRankingInputs } from '../../src/platform-batches/wave4/d11-commerce-rankings.ts'

const maps = 'https://blog.google/products-and-platforms/products/maps/google-maps-fan-favorite-dining-list/'
const expedia = 'https://partner.expediagroup.com/en-us/resources/blog/q1-2026-travel-trends-insights'
const expediaQ3 = 'https://partner.expediagroup.com/en-us/resources/blog/q3-2026-travel-trends-insights'
const mapsDocument = `<link rel="canonical" href="${maps}">
  <h2>🚗 The most-navigated-to dining spots in every city</h2>
  <ul><li>Chicago: <a href="https://maps.google.com/maps?cid=18021047304236743757">Pequod's Pizza</a></li>
  <li>Montréal: <a href="https://maps.google.com/maps?cid=15663978984235595840">Schwartz's Deli</a></li></ul>
  <h2>💵Top-reviewed spots for big portions and small checks</h2>
  <ul><li>Atlanta: <a href="https://maps.app.goo.gl/w2MURxYBCBjXQLSz9">BACHI BOX</a></li>
  <li>Chicago: <a href="https://maps.google.com/maps?cid=8600291923304866831">Shanghai Inn Restaurant</a></li></ul>`
const expediaDocument = `<link rel="canonical" href="${expedia}">
  <div><h3> Ski towns showing strong growth: </h3></div><hr>
  <div><ol><li>South Lake Tahoe, California: &plus;115%</li><li>Whistler, British&nbsp;Columbia: +45%</li>
  <li>Vail, Colorado: +40%</li><li>Breckenridge, Colorado: +30%</li><li>Aspen, Colorado: +30%</li></ol></div>
  <div><h3>Beach&nbsp;destinations&nbsp;showing&nbsp;strong growth:</h3></div><hr>
  <ol><li>St. Augustine, Florida: +115%</li><li>Naples, Florida: +60%</li>
  <li>Acapulco, Mexico: +60%</li><li>Hollywood, Florida: +50%</li></ol>`

function input(name: string) {
  const adapter = wave4D11CommerceRankingInputs.find(([source]) => source === name)?.[1]
  if (!adapter?.readFixed) throw new Error('Missing ranking reader')
  return { resolve: adapter.resolve.bind(adapter), read: adapter.readFixed }
}

function resolved(name: string, selected: string) {
  const adapter = input(name)
  const url = adapter.resolve(selected, 'F4')
  if (!url) throw new Error('Missing ranking selector')
  return { url, read: adapter.read }
}

describe('first-party commerce rankings', () => {
  it('rejects unsupported places, arbitrary URLs, and other flows before fetching', () => {
    expect(input('Google Maps商家').resolve('2026/osaka/directions', 'F4')).toBeUndefined()
    expect(input('Google Maps商家').resolve(maps, 'F4')).toBeUndefined()
    expect(input('Expedia').resolve('2026-q1/ski', 'F1')).toBeUndefined()
    expect(input('Expedia').resolve('2026-q4/ski', 'F4')).toBeUndefined()
  })

  it('preserves the requested city and metric and the original Maps place link', async () => {
    const directions = resolved('Google Maps商家', '2026/montreal/directions')
    const budget = resolved('Google Maps商家', '2026/atlanta/budget')
    const fetcher: typeof fetch = async (address) => {
      expect((typeof address === 'string' ? address : address instanceof URL ? address.href : address.url)).toBe(maps)
      return new Response(mapsDocument)
    }
    const mostNavigated: unknown = expect.stringContaining('Montréal · Most navigated to')
    await expect(directions.read(directions.url, fetcher)).resolves.toMatchObject([{
      title: "Schwartz's Deli", url: 'https://maps.google.com/maps?cid=15663978984235595840',
      content: { text: mostNavigated, format: 'text' },
    }])
    await expect(budget.read(budget.url, fetcher)).resolves.toMatchObject([{
      title: 'BACHI BOX', url: 'https://maps.app.goo.gl/w2MURxYBCBjXQLSz9',
    }])
    await expect(directions.read(directions.url, async () => new Response(mapsDocument.replace('maps.google.com/maps?cid=1566', 'example.org/maps?cid=1566')))).rejects.toThrow('no valid winner')
  })

  it('reads each selected Expedia list in the publisher’s displayed order', async () => {
    const ski = resolved('Expedia', '2026-q1/ski')
    const beach = resolved('Expedia', '2026-q1/beach')
    const fetcher: typeof fetch = async (address) => {
      expect((typeof address === 'string' ? address : address instanceof URL ? address.href : address.url)).toBe(expedia)
      return new Response(expediaDocument)
    }
    expect((await ski.read(ski.url, fetcher)).map(row => row.title)).toEqual([
      'South Lake Tahoe, California', 'Whistler, British Columbia', 'Vail, Colorado', 'Breckenridge, Colorado', 'Aspen, Colorado',
    ])
    expect((await beach.read(beach.url, fetcher)).map(row => row.title)).toEqual([
      'St. Augustine, Florida', 'Naples, Florida', 'Acapulco, Mexico', 'Hollywood, Florida',
    ])
    await expect(ski.read(ski.url, async () => new Response(expediaDocument.replace('+40%', '+46%')))).rejects.toThrow('invalid entry')
    await expect(beach.read(beach.url, async () => new Response(expediaDocument.replace('<li>Naples, Florida: +60%</li>', '')))).rejects.toThrow('incomplete')
  })

  it('distinguishes a wrong publication and a blocked response from an empty ranking', async () => {
    const adapter = resolved('Google Maps商家', '2026/chicago/directions')
    await expect(adapter.read(adapter.url, async () => new Response(expediaDocument))).rejects.toThrow('another ranking publication')
    await expect(adapter.read(adapter.url, async () => new Response('', { status: 429 }))).rejects.toThrow('HTTP 429')
  })

  it('reads the regional destination list without crossing into the Vrbo list', async () => {
    const adapter = resolved('Expedia', '2026-q3/apac')
    const rows = Array.from({ length: 9 }, (_, index) => `<li>Destination ${index + 1}</li>`).join('')
    const head = `<link rel="canonical" href="${expediaQ3}"><h3>Top searched destinations by region</h3>`
    const vrbo = `<h2>Texas gains popularity among NORAM Vrbo travelers</h2><h4>For APAC travelers</h4><ol>${rows}<li>Vrbo decoy</li></ol>`
    const ranking = `<h4>For APAC travelers</h4><ol>${rows}<li>Busan, South Korea*</li></ol>`
    const items = await adapter.read(adapter.url, async (request) => {
      expect((typeof request === 'string' ? request : request instanceof URL ? request.href : request.url)).toBe(expediaQ3)
      return new Response(head + ranking + vrbo)
    })
    expect(items).toHaveLength(10)
    const newlyRanked: unknown = expect.stringContaining('New in the top ten')
    expect(items.at(-1)).toMatchObject({ title: 'Busan, South Korea', summary: newlyRanked })
    await expect(adapter.read(adapter.url, async () => new Response(head + vrbo))).rejects.toThrow('unavailable')
  })
})
