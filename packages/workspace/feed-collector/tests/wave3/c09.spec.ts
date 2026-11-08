import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c09.ts'

const recommendations = publicRoutes.find(route => route.sourceName === 'Lemon8' && route.flow === 'F1')!
const lemon8 = inputSources.get('Lemon8')!

function page(payload: Record<string, unknown>, encoded = true, route = 'routes/feed'): string {
  const json = JSON.stringify({ state: { loaderData: { root: {}, [route]: payload } } })
  const body = encoded ? encodeURIComponent(json) : json
  return `<script type="application/json" data-ttark="__remixContext">${body}</script>`
}

function post(id: string, handle: string, title: string, shortContent = ''): Record<string, unknown> {
  return { groupId: id, title, shortContent, author: { linkName: handle } }
}

describe('Lemon8 For You', () => {
  const parse = recommendations.parse!

  it('keeps recommendation posts and drops malformed rows', () => {
    const items = Array.from({ length: 31 }, (_, index) => post(`1${String(index).padStart(16, '0')}`, 'lylassecret10', `Post ${index}`))
    items[0] = post('7688773958170182174', 'lylassecret10', ' OOTD ', 'Love my dress!')
    items[1] = post('7675584910240875039', 'gmurillo.17', '   ', '  Pizza sliders ')
    const parsed = parse(page({ '$FeedData+foryou': { params: { category: '0' }, items: [
      ...items,
      post('12', 'lylassecret10', 'Short'),
      { groupId: 7688773958170182174, title: 'Number', author: { linkName: 'lylassecret10' } },
      post('7703748311043392031', 'not handle', 'Bad handle'),
      post('7703811917575504415', 'lylassecret10', ' ', ' '),
      null,
    ] } }))
    expect(parsed).toHaveLength(30)
    expect(parsed[0]).toEqual({
      id: '7688773958170182174', title: 'OOTD', url: 'https://www.lemon8-app.com/@lylassecret10/7688773958170182174?region=us',
    })
    expect(parsed[1]).toEqual({
      id: '7675584910240875039', title: 'Pizza sliders', url: 'https://www.lemon8-app.com/@gmurillo.17/7675584910240875039?region=us',
    })
    expect(recommendations.url).toBe('https://www.lemon8-app.com/feed/foryou?region=us')
    expect(recommendations.url).not.toContain('rsshub.app')
  })

  it('accepts a raw remix document and rejects other feeds', () => {
    expect(parse(page({ '$FeedData+foryou': { params: { category: '0' }, items: [
      post('7688773958170182174', 'lylassecret10', 'OOTD'),
    ] } }, false))).toEqual([
      { id: '7688773958170182174', title: 'OOTD', url: 'https://www.lemon8-app.com/@lylassecret10/7688773958170182174?region=us' },
    ])
    expect(() => parse('ratelimit triggered')).toThrow('Invalid Lemon8 recommendations')
    expect(() => parse('<script data-ttark="__remixContext">%7B%</script>')).toThrow('Invalid Lemon8 recommendations')
    expect(() => parse(page({ '$FeedData+following': { params: { category: '0' }, items: [] } }))).toThrow('Invalid Lemon8 recommendations')
    expect(() => parse(page({ '$FeedData+foryou': { params: { category: '1' }, items: [] } }))).toThrow('Invalid Lemon8 recommendations')
    expect(() => parse(page({ '$FeedData+foryou': { params: { category: '0' }, items: {} } }))).toThrow('Invalid Lemon8 recommendations')
  })
})

describe('Lemon8 author posts', () => {
  const parse = lemon8.parse!

  it('keeps that author and drops other authors', () => {
    expect(parse(page({ '$UserPost+%40lylassecret10': { items: [
      post('7704038144299024927', 'lylassecret10', ' OOTD '),
      post('7703974393558434335', 'someoneelse', 'Other'),
      post('12', 'lylassecret10', 'Short'),
    ] } }))).toEqual([
      { id: '7704038144299024927', title: 'OOTD', url: 'https://www.lemon8-app.com/@lylassecret10/7704038144299024927?region=us' },
    ])
    expect(lemon8.resolve('lylassecret10', 'F5')?.href).toBe('https://www.lemon8-app.com/@lylassecret10?region=us')
    expect(lemon8.resolve('gmurillo.17', 'F5')?.href).toBe('https://www.lemon8-app.com/@gmurillo.17?region=us')
    expect(lemon8.resolve('@lylassecret10', 'F5')).toBeUndefined()
    expect(lemon8.resolve('a.', 'F5')).toBeUndefined()
    expect(lemon8.resolve('../lylassecret10', 'F5')).toBeUndefined()
    expect(lemon8.resolve('lylassecret10', 'F1')).toBeUndefined()
  })

  it('rejects a document that is not one author post list', () => {
    expect(() => parse(page({}))).toThrow('Invalid Lemon8 author')
    expect(() => parse(page({
      '$UserPost+%40lylassecret10': { items: [] },
      '$UserPost+%40gmurillo.17': { items: [] },
    }))).toThrow('Invalid Lemon8 author')
  })

  it('reads the selected author and reports HTTP failures', async () => {
    const html = page({ '$UserPost+%40lylassecret10': { items: [post('7704038144299024927', 'lylassecret10', 'OOTD')] } })
    const read = lemon8.readFixed!
    await expect(read(new URL('https://www.lemon8-app.com/@lylassecret10?region=us'), async () => new Response(html, { status: 200 }))).resolves.toEqual([
      { id: '7704038144299024927', title: 'OOTD', url: 'https://www.lemon8-app.com/@lylassecret10/7704038144299024927?region=us' },
    ])
    await expect(read(new URL('https://www.lemon8-app.com/@lylassecret10?region=us'), async () => new Response('no', { status: 503 }))).rejects.toThrow('Lemon8 author returned HTTP 503')
    await expect(read(new URL('https://www.lemon8-app.com/@lylassecret10?region=us'), async () => new Response(page({
      '$UserPost+%40booksandmomthings': { items: [post('7677007508350714382', 'booksandmomthings', 'Cookies')] },
    }), { status: 200 }))).rejects.toThrow('Invalid Lemon8 author')
    await expect(read(new URL('https://www.lemon8-app.com/feed/foryou'), async () => new Response(html, { status: 200 }))).rejects.toThrow('Invalid Lemon8 author')
  })
})

it('reads the selected topic’s Popular list in provider order and excludes Recent', async () => {
  const id = '7218029637003558917'
  const url = lemon8.resolve(id, 'F4')
  if (!url || !lemon8.readFixed) throw new Error('Lemon8 topic route unavailable')
  expect(url.href).toBe(`https://www.lemon8-app.com/topic/${id}?region=us`)
  expect(lemon8.resolve(url.href, 'F4')?.href).toBe(url.href)
  expect(lemon8.resolve(url.href.replace('region=us', 'region=my'), 'F4')).toBeUndefined()
  expect(lemon8.resolve(url.href.replace('www.lemon8-app.com', 'example.com'), 'F4')).toBeUndefined()
  const first = post('7701434343235551758', 'lemon8fashion', 'First Popular post')
  const second = post('7699592336422076942', 'alliewelsh_', 'Second Popular post')
  const provider = (topicId: string, includePopular = true) => page({
    $SEOCurrentTraffic: { canonicalUrl: url.href, pageType: 'hashtag', hashtagId: topicId },
    [`$HashtagInfo+${id}`]: { id: topicId, stream_tab_list: [{ tab_name_en: 'Popular', sort_type: 0 }] },
    [`$HashtagRecentPost+${id}`]: { items: [post('7704912397114360333', 'author', 'Newest post')] },
    ...(includePopular && { [`$HashtagPopularPost+${id}`]: { items: [first, second, first] } }),
  }, true, 'routes/topic.$hashtag_id')
  expect((await lemon8.readFixed(url, async () => new Response(provider(id)))).map(item => item.id))
    .toEqual([first.groupId, second.groupId])
  await expect(lemon8.readFixed(url, async () => new Response(provider('7217499226577190917')))).rejects.toThrow('Invalid Lemon8 Popular topic')
  await expect(lemon8.readFixed(url, async () => new Response(provider(id, false)))).rejects.toThrow('Invalid Lemon8 Popular topic')
})
