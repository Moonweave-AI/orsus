import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a06.ts'

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
  <url>
    <loc>https://www.cnn.com/2026/11/04/world/example</loc>
    <news:news><news:publication_date>2026-11-04T16:37:19.325Z</news:publication_date><news:title><![CDATA[A &amp; B]]></news:title></news:news>
  </url>
  <url>
    <news:news><news:title>No location</news:title></news:news>
  </url>
  <url>
    <loc>https://evil.test/story</loc>
    <news:news><news:title>Outside</news:title></news:news>
  </url>
  <url>
    <loc>https://www.cnn.com/2026/11/04/world/untitled</loc>
    <news:news><news:title>   </news:title></news:news>
  </url>
  <url>
    <loc>https://www.cnn.com/politics/maps</loc>
    <news:news><news:title>Maps &#38;</news:title></news:news>
  </url>
  <url><loc>https://www.cnn.com/2026/11/05/unclosed</loc>
</urlset>`

describe('wave 1 group a06', () => {
  it('parses CNN news sitemap rows and rejects a document that is not a sitemap', () => {
    const parse = publicRoutes.find(route => route.sourceName === 'CNN' && route.flow === 'F4')!.parse!
    expect(publicRoutes.find(route => route.sourceName === 'CNN' && route.flow === 'F5')!.parse).toBe(parse)
    expect(parse(sitemap)).toEqual([
      { id: 'https://www.cnn.com/2026/11/04/world/example', title: 'A & B', url: 'https://www.cnn.com/2026/11/04/world/example', publishedAt: '2026-11-04T16:37:19.325Z' },
      { id: 'https://www.cnn.com/politics/maps', title: 'Maps &', url: 'https://www.cnn.com/politics/maps' },
    ])
    expect(parse('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>')).toEqual([])
    expect(() => parse('<html></html>')).toThrow('Invalid CNN news sitemap')
    expect(() => parse('<urlset></urlset>')).toThrow('Invalid CNN news sitemap')
  })

  it('resolves an official medRxiv subject and rejects the homepage list', () => {
    const source = inputSources.get('medRxiv')!
    expect(source.resolve('Epidemiology', 'F2')!.href).toBe('https://connect.medrxiv.org/medrxiv_xml.php?subject=Epidemiology')
    expect(source.resolve('infectious_diseases', 'F2')!.searchParams.get('subject')).toBe('infectious_diseases')
    expect(source.resolve('all', 'F2')).toBeUndefined()
    expect(source.resolve('epidemiology', 'F2')).toBeUndefined()
    expect(source.resolve('nursing+nutrition', 'F2')).toBeUndefined()
    expect(source.resolve('Epidemiology', 'F4')).toBeUndefined()
    expect(source.fixedOrigin).toBe('https://connect.medrxiv.org')
  })
})
