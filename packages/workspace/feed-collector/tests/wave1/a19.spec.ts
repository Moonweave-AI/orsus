import { expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a19.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const gallery = {
  results: [{ extensions: [
    { extensionId: 'abc', publisher: { publisherName: 'ms-python' }, extensionName: 'python', displayName: ' Python ', lastUpdated: '2026-01-01', shortDescription: ' IntelliSense ' },
    { extensionId: 'other', publisher: { publisherName: 'eamodio' }, extensionName: 'gitlens', lastUpdated: '2026-01-02' },
    { extensionId: 'bad', publisher: { publisherName: '../x' }, extensionName: 'python', lastUpdated: 'now' },
    { extensionId: '', publisher: { publisherName: 'ms-python' }, extensionName: 'python', lastUpdated: '2026-01-01' },
  ] }],
}

it('lists the fixed public documents for this group', () => {
  expect(publicRoutes.map(route => [route.sourceName, route.flow, route.url])).toEqual([
    ['VS Code Marketplace', 'F4', 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.2-preview.1'],
    ['Glassnode', 'F4', 'https://research.glassnode.com/tag/market-pulse/rss/'],
    ['Glassnode', 'F5', 'https://research.glassnode.com/rss/'],
    ['Airbnb', 'F5', 'https://medium.com/feed/airbnb-engineering'],
    ['Tripadvisor', 'F5', 'https://tripadvisor.mediaroom.com/press-releases?pagetemplate=rss'],
    ['Yelp', 'F1', 'https://blog.yelp.com/category/community/feed/'],
    ['Yelp', 'F3', 'https://engineeringblog.yelp.com/feed.xml'],
    ['Yelp', 'F4', 'https://blog.yelp.com/category/news/feed/'],
    ['Yelp', 'F5', 'https://blog.yelp.com/feed/'],
    ['Apple Music', 'F1', 'https://rss.marketingtools.apple.com/api/v2/us/music/most-played/25/playlists.json'],
    ['Apple Music', 'F4', 'https://rss.marketingtools.apple.com/api/v2/us/music/most-played/25/songs.json'],
    ['Mixcloud', 'F1', 'https://api.mixcloud.com/discover/all/latest/?limit=20'],
    ['Mixcloud', 'F4', 'https://api.mixcloud.com/discover/all/popular/?limit=20'],
  ])
  const ranking = publicRoutes.find(route => route.sourceName === 'VS Code Marketplace')
  expect(ranking?.postJson).toContain('"sortBy":4')
})

it('normalizes marketplace install rankings and drops malformed extensions', () => {
  const parse = publicRoutes.find(route => route.sourceName === 'VS Code Marketplace')!.parse!
  expect(parse(JSON.stringify(gallery))).toEqual([
    { id: 'abc:2026-01-01', title: 'Python', url: 'https://marketplace.visualstudio.com/items?itemName=ms-python.python', publishedAt: '2026-01-01', summary: 'IntelliSense' },
    { id: 'other:2026-01-02', title: 'gitlens', url: 'https://marketplace.visualstudio.com/items?itemName=eamodio.gitlens', publishedAt: '2026-01-02' },
  ])
  expect(() => parse('{"results":[{}]}')).toThrow('Invalid VS Code Marketplace feed')
  expect(() => parse('[]')).toThrow('Invalid VS Code Marketplace feed')
  expect(() => parse('{')).toThrow('Invalid VS Code Marketplace feed')
})

it('resolves a publisher query and keeps only that publisher', async () => {
  const adapter = inputSources.get('VS Code Marketplace')!
  expect(adapter.resolve('ms-python', 'F4')).toBeUndefined()
  expect(adapter.resolve('../ms', 'F2')).toBeUndefined()
  const url = adapter.resolve('ms-python', 'F2')!
  expect(url.searchParams.get('publisher')).toBe('ms-python')
  expect(url.origin).toBe('https://marketplace.visualstudio.com')
  const fetcher: typeof fetch = async (input, init) => {
    expect(requestUrl(input)).not.toContain('publisher=')
    expect(init?.method).toBe('POST')
    return new Response(JSON.stringify(gallery), { status: 200 })
  }
  await expect(adapter.readFixed!(url, fetcher)).resolves.toEqual([
    { id: 'abc:2026-01-01', title: 'Python', url: 'https://marketplace.visualstudio.com/items?itemName=ms-python.python', publishedAt: '2026-01-01', summary: 'IntelliSense' },
  ])
  const rejected = new URL(url.href)
  rejected.searchParams.set('publisher', '../x')
  const untouched: typeof fetch = async () => { throw new Error('fetched') }
  await expect(adapter.readFixed!(rejected, untouched)).rejects.toThrow('Invalid Marketplace publisher')
  await expect(adapter.readFixed!(url, async () => new Response('', { status: 503 }))).rejects.toThrow('VS Code Marketplace returned HTTP 503')
})

it('normalizes Apple charts and artist lookups', () => {
  const parse = publicRoutes.find(route => route.sourceName === 'Apple Music' && route.flow === 'F1')!.parse!
  expect(parse(JSON.stringify({ feed: { results: [
    { id: 'pl.abc', name: ' Essentials ', url: 'https://music.apple.com/us/playlist/essentials/pl.abc' },
    { id: '../bad', name: 'Nope', url: 'https://music.apple.com/us/playlist/nope' },
    { id: '123', name: ' ', url: 'https://music.apple.com/us/song/123' },
  ] } }))).toEqual([
    { id: 'pl.abc', title: 'Essentials', url: 'https://music.apple.com/us/playlist/essentials/pl.abc' },
  ])
  expect(() => parse('{"feed":{}}')).toThrow('Invalid Apple Music chart')
  const lookup = inputSources.get('Apple Music')!
  expect(lookup.resolve('909253', 'F1')).toBeUndefined()
  expect(lookup.resolve('abc', 'F5')).toBeUndefined()
  expect(lookup.resolve('909253', 'F2')!.searchParams.get('entity')).toBe('album')
  expect(lookup.resolve('909253', 'F5')!.href).toBe('https://itunes.apple.com/lookup?id=909253&entity=song&limit=25')
  expect(lookup.parse!(JSON.stringify({ results: [
    { wrapperType: 'artist', artistName: 'Jack Johnson' },
    { wrapperType: 'track', trackId: 255145362, trackName: ' Imagine ', trackViewUrl: 'https://music.apple.com/us/album/imagine/1?i=255145362', releaseDate: '2007-06-11T12:00:00Z' },
    { wrapperType: 'collection', collectionId: 1, collectionName: 'Bad', collectionViewUrl: 'http://music.apple.com/us/album/1' },
  ] }))).toEqual([
    { id: '255145362', title: 'Imagine', url: 'https://music.apple.com/us/album/imagine/1?i=255145362', publishedAt: '2007-06-11T12:00:00Z' },
  ])
  expect(() => lookup.parse!('{"results":{}}')).toThrow('Invalid Apple Music lookup')
})

it('normalizes Mixcloud lists and selected user feeds', () => {
  const parse = publicRoutes.find(route => route.sourceName === 'Mixcloud' && route.flow === 'F4')!.parse!
  expect(parse(JSON.stringify({ data: [
    { key: '/spartacus/show/', name: ' Show ', url: 'https://www.mixcloud.com/spartacus/show/', created_time: '2026-10-21T22:03:40Z' },
    { key: '/../secret/', name: 'Secret', url: 'https://www.mixcloud.com/secret/' },
    { key: '/ok/', name: ' ', url: 'https://www.mixcloud.com/ok/' },
  ] }))).toEqual([
    { id: '/spartacus/show/', title: 'Show', url: 'https://www.mixcloud.com/spartacus/show/', publishedAt: '2026-10-21T22:03:40Z' },
  ])
  expect(() => parse('{"data":{}}')).toThrow('Invalid Mixcloud feed')
  const adapter = inputSources.get('Mixcloud')!
  expect(adapter.resolve('spartacus', 'F1')).toBeUndefined()
  expect(adapter.resolve('bad/name', 'F2')).toBeUndefined()
  expect(adapter.resolve('spartacus', 'F2')!.href).toBe('https://api.mixcloud.com/spartacus/following/?limit=20')
  expect(adapter.resolve('spartacus', 'F5')!.href).toBe('https://api.mixcloud.com/spartacus/cloudcasts/?limit=20')
})
