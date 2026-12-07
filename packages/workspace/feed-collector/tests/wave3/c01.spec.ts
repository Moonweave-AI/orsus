import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c01.ts'

const hotels = publicRoutes.find(route => route.sourceName === 'Tripadvisor' && route.flow === 'F4')!

function rankingPage(world: string, extra = ''): string {
  return [
    "<p>Travelers' Choice Awards: Best of the Best Hotels</p>",
    '<p>over the 12-month period from January 1, 2024, through December 31, 2024.</p>',
    '<p>Top Hotels in the World</p>',
    world,
    '<p>Top Hotels in the U.S.</p>',
    extra,
  ].join('')
}

describe('wave 3 group c01', () => {
  it('publishes the verified hotel ranking', () => {
    expect(publicRoutes.map(route => [route.sourceName, route.flow])).toEqual([
      ['Tripadvisor', 'F4'],
    ])
    expect(publicRoutes.every(route => route.url.startsWith('https://') && !route.url.includes('rsshub.app'))).toBe(true)
    expect(hotels.userAgent).toBe(DEFAULT_USER_AGENT)
    expect(inputSources.size).toBe(0)
  })

  it('reads the 2025 hotel ranking and rejects a page without the window', () => {
    const body = rankingPage([
      '<a href="https://c212.net/c/link/?u=https%3A%2F%2Fwww.tripadvisor.com%2FHotel_Review-g189158-d8285376&amp;a=Secrets">Secrets Akumal Riviera Maya</a>',
      '<a href="https://www.tripadvisor.com/Hotel_Review-g189158-d12921262">Grandvrio</a>',
      '<a href="https://www.tripadvisor.com/Hotel_Review-g189158-d12921262">Ocean Resort Danang</a>',
      '<a href="https://www.tripadvisor.com/Hotel_Review-g189158-d1"> </a>',
    ].join(''), '<a href="https://www.tripadvisor.com/Hotel_Review-g1-d999">French Quarter Inn</a>')
    expect(hotels.parse!(body)).toEqual([
      { id: '8285376', title: 'Secrets Akumal Riviera Maya', url: 'https://www.tripadvisor.com/Hotel_Review-g189158-d8285376' },
      { id: '12921262', title: 'Grandvrio Ocean Resort Danang', url: 'https://www.tripadvisor.com/Hotel_Review-g189158-d12921262' },
    ])
    expect(() => hotels.parse!('<html></html>')).toThrow('Invalid Tripadvisor hotel ranking')
    expect(() => hotels.parse!(body.replace('January 1, 2024', 'this year'))).toThrow('Invalid Tripadvisor hotel ranking')
  })

})
