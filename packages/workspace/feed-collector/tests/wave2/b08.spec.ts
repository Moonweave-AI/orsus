import { describe, expect, it, vi } from 'vitest'
import { bitchuteNativeDetail, bitchuteNativeSearch, inputSources, publicRoutes } from '../../src/platform-batches/wave2/b08.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)

describe('b08 public parsers', () => {
  it('keeps Bitchute videos and drops rows whose path does not match the id', () => {
    const parse = route('Bitchute', 'F4')!.parse!
    expect(parse(JSON.stringify({ videos: [
      { video_id: '98gITDev5qk', video_name: ' Line ', video_url: '/video/98gITDev5qk/', date_published: '2026-11-05T09:23:47.591738Z' },
      { video_id: '98gITDev5qk', video_name: 'Moved', video_url: '/video/other/' },
      { video_id: 'short', video_name: 'Bad', video_url: '/video/short/' },
    ] }))).toEqual([{ id: '98gITDev5qk', title: 'Line', url: 'https://www.bitchute.com/video/98gITDev5qk/', publishedAt: '2026-11-05T09:23:47.591738Z' }])
    expect(() => parse('{"videos":{}}')).toThrow('Invalid Bitchute videos')
    expect(route('Bitchute', 'F1')!.url).toBe('https://api.bitchute.com/api/beta9/videos')
    expect(JSON.parse(route('Bitchute', 'F1')!.postJson!)).toEqual({ selection: 'suggested', offset: 0, limit: 20, advertisable: true })
    expect(JSON.parse(route('Bitchute', 'F4')!.postJson!)).toMatchObject({ selection: 'popular' })
  })

  it('searches BitChute video results and opens the exact published description', () => {
    const id = 'JXqeju6KXl4'
    const [item] = bitchuteNativeSearch.parse(JSON.stringify({ videos: [{ video_id: id, video_url: `/video/${id}/`, video_name: 'Astronomy' }] }))
    expect(bitchuteNativeSearch.resolve('astronomy').pathname).toBe('/api/beta/search2/videos')
    expect(bitchuteNativeSearch.postJson?.('astronomy')).toBe('{"query":"astronomy","offset":0,"limit":20}')
    expect(bitchuteNativeDetail.resolve(item!, 'F1')?.pathname).toBe('/api/beta9/video')
    expect(bitchuteNativeDetail.postJson?.(item!)).toBe(`{"video_id":"${id}"}`)
    const detail = { video_id: id, state_id: 'published', description: 'Night sky notes' }
    expect(bitchuteNativeDetail.parse(JSON.stringify(detail), item!)).toEqual({ text: detail.description, format: 'text' })
    expect(bitchuteNativeDetail.parse(JSON.stringify({ ...detail, state_id: 'deleted' }), item!)).toBeUndefined()
  })

  it('keeps Bilibili recommendations and region rankings', () => {
    const recommend = route('Bilibili', 'F1')!.parse!
    expect(recommend(JSON.stringify({ code: 0, data: { item: [
      { bvid: 'BV1VxxQ6qEom', title: ' Rec ', pubdate: 1793787000 },
      { bvid: 'short', title: 'Bad' },
    ] } }))).toEqual([{ id: 'BV1VxxQ6qEom', title: 'Rec', url: 'https://www.bilibili.com/video/BV1VxxQ6qEom', publishedAt: '2026-11-04T10:10:00.000Z' }])
    expect(() => recommend('{"code":-352,"data":{}}')).toThrow('Invalid Bilibili recommendations')
    const region = inputSources.get('Bilibili')!
    expect(region.resolve('1', 'F3')?.href).toBe('https://api.bilibili.com/x/web-interface/ranking/region?rid=1&day=3')
    expect(region.resolve('0', 'F3')).toBeUndefined()
    expect(region.resolve('1', 'F4')).toBeUndefined()
    const parse = region.parse!
    expect(parse(JSON.stringify({ code: 0, data: [
      { bvid: 'BV1B8ZJYTEPg', title: ' Rank ', create: '2025-03-31 18:47' },
      { bvid: 'BV1B8ZJYTEPg', title: ' ', create: 'today' },
    ] }))).toEqual([{ id: 'BV1B8ZJYTEPg', title: 'Rank', url: 'https://www.bilibili.com/video/BV1B8ZJYTEPg', publishedAt: '2025-03-31 18:47' }])
    expect(() => parse('{"code":0,"data":{}}')).toThrow('Invalid Bilibili region ranking')
  })

  it('keeps GOG catalog rows for three distinct orders', () => {
    const parse = route('GOG', 'F5')!.parse!
    expect(parse(JSON.stringify({ products: [
      { id: '1477689565', title: ' Thief ', storeLink: 'https://www.gog.com/en/game/thief', storeReleaseDate: '2026.11.05' },
      { id: '1', title: 'Offsite', storeLink: 'https://evil.test/game' },
      { id: 0, title: 'Zero', storeLink: 'https://www.gog.com/en/game/zero' },
    ] }))).toEqual([{ id: '1477689565', title: 'Thief', url: 'https://www.gog.com/en/game/thief', publishedAt: '2026-11-05' }])
    expect(() => parse('{}')).toThrow('Invalid GOG catalog')
    expect(route('GOG', 'F1')!.url).toContain('order=desc:trending')
    expect(route('GOG', 'F4')!.url).toContain('order=desc:bestselling')
    expect(route('GOG', 'F5')!.url).not.toBe(route('GOG', 'F1')!.url)
  })

  it('reads the Rumble Trending list in provider order', () => {
    const routeF4 = route('Rumble', 'F4')!
    const card = (id: string, path: string, title: string) => `<li class="video-listing-entry"><article class="video-item">
      <a class="video-item--a" href="${path}">Preview</a><time class="video-item--time" datetime=2026-07-30T20:31:21+00:00></time>
      <h3 class=video-item--title>${title}</h3><div class=rumbles-vote data-type=1 data-id="${id}"></div></article></li>`
    const shell = (title: string, cards: string) => `<link rel=canonical href="${routeF4.url.replaceAll('&', '&amp;')}">
      <main><h1>${title}</h1><ol>${cards}</ol></main>`
    const ordered = card('442269094', '/v7dhw5u-bounce.html', ' Bounce &amp; play ')
      + card('2', 'https://evil.test/v7dhw5u.html', 'Unrelated')
      + card('442269093', '/v7dhw5t.html?tracking=1', 'Second')
    expect(routeF4.url).toBe('https://rumble.com/videos?sort=views&date=today')
    expect(routeF4.parse!(shell('Trending', ordered))).toEqual([
      { id: '442269094', title: 'Bounce & play', url: 'https://rumble.com/v7dhw5u-bounce.html', publishedAt: '2026-07-30T20:31:21+00:00' },
      { id: '442269093', title: 'Second', url: 'https://rumble.com/v7dhw5t.html', publishedAt: '2026-07-30T20:31:21+00:00' },
    ])
    expect(() => routeF4.parse!(shell('Live Streams', ordered))).toThrow('Invalid Rumble Trending page')
    expect(() => routeF4.parse!(shell('Trending', ''))).toThrow('Missing Rumble Trending videos')
  })

  it('reads the Rumble channel video grid embedded in a page', () => {
    const channel = inputSources.get('Rumble')!
    const parse = channel.parse!
    const page = `<rum-videos-grid><script type="application/json">{"items":[
      {"id":442269094,"title":" Bounce ","url":"https://rumble.com/v7dhw5u.html","upload_date":"2026-07-30T20:31:21+00:00"},
      {"id":1,"title":"Offsite","url":"https://evil.test/v"},
      {"id":"x","title":"Bad","url":"https://rumble.com/x"}
    ]}</script></rum-videos-grid>`
    expect(parse(page)).toEqual([{ id: '442269094', title: 'Bounce', url: 'https://rumble.com/v7dhw5u.html', publishedAt: '2026-07-30T20:31:21+00:00' }])
    expect(() => parse('<html></html>')).toThrow('Invalid Rumble video grid')
    expect(() => parse('<rum-videos-grid><script type="application/json">{</script></rum-videos-grid>')).toThrow('Invalid Rumble video grid')
    expect(channel.resolve('c/MikhailaPeterson', 'F5')?.href).toBe('https://rumble.com/c/MikhailaPeterson')
    expect(channel.resolve('c/..', 'F5')).toBeUndefined()
    expect(channel.resolve('user/a/b', 'F5')).toBeUndefined()
    expect(route('Rumble', 'F1')!.url).toBe('https://rumble.com/rss.php')
  })

  it('leaves NeoGAF threads to the anonymous Desktop reader', () => {
    expect(route('NeoGAF', 'F3')).toBeUndefined()
  })
})

describe('b08 selected documents', () => {
  it('resolves a Bitchute channel feed and rejects other flows', () => {
    const adapter = inputSources.get('Bitchute')!
    expect(adapter.resolve('infowars', 'F5')?.href).toBe('https://api.bitchute.com/feeds/rss/channel/infowars/')
    expect(adapter.resolve('../x', 'F5')).toBeUndefined()
    expect(adapter.resolve('infowars', 'F2')).toBeUndefined()
  })

  it('reads a 4chan board, ranks its catalog, and reads one thread', async () => {
    const adapter = inputSources.get('4chan')!
    expect(adapter.resolve('po', 'F3')?.href).toBe('https://a.4cdn.org/po/1.json')
    expect(adapter.resolve('po', 'F4')?.href).toBe('https://a.4cdn.org/po/catalog.json')
    expect(adapter.resolve('g/105076684', 'F5')?.href).toBe('https://a.4cdn.org/g/thread/105076684.json')
    expect(adapter.resolve('../g', 'F3')).toBeUndefined()
    expect(adapter.resolve('po', 'F5')).toBeUndefined()
    const read = adapter.readFixed!
    const board = await read(adapter.resolve('po', 'F3')!, vi.fn<typeof fetch>(async () => Response.json({ threads: [
      { posts: [{ no: 10, sub: ' Sticky ', time: 1745612650 }] },
      { posts: [{ no: 11, com: '<b>Hello</b>' }] },
      { posts: [{ no: 0, sub: 'Zero' }] },
    ] })))
    expect(board).toEqual([
      { id: '10', title: 'Sticky', url: 'https://boards.4chan.org/po/thread/10#p10', publishedAt: '2025-04-25T20:24:10.000Z' },
      { id: '11', title: 'Hello', url: 'https://boards.4chan.org/po/thread/11#p11' },
    ])
    const catalog = await read(adapter.resolve('po', 'F4')!, vi.fn<typeof fetch>(async () => Response.json([
      { threads: [{ no: 2, sub: 'Low', replies: 1 }, { no: 9, semantic_url: 'high-thread', replies: 40 }, { no: 3, sub: 'Bad' }] },
    ])))
    expect(catalog.map(item => item.id)).toEqual(['9', '2'])
    expect(catalog[0]).toMatchObject({ title: 'high thread', url: 'https://boards.4chan.org/po/thread/9#p9' })
    const thread = await read(adapter.resolve('g/105076684', 'F5')!, vi.fn<typeof fetch>(async () => Response.json({ posts: [
      { no: 105076684, sub: 'Op' },
      { no: 105076685, com: 'Reply' },
      { no: 1.5, com: 'Skip' },
    ] })))
    expect(thread).toEqual([
      { id: '105076684', title: 'Op', url: 'https://boards.4chan.org/g/thread/105076684#p105076684' },
      { id: '105076685', title: 'Reply', url: 'https://boards.4chan.org/g/thread/105076684#p105076685' },
    ])
    await expect(read(new URL('https://a.4cdn.org/po/threads.json'), vi.fn())).rejects.toThrow('Invalid 4chan resource')
    await expect(read(adapter.resolve('po', 'F3')!, vi.fn<typeof fetch>(async () => new Response('no', { status: 404 })))).rejects.toThrow('4chan returned HTTP 404')
    await expect(read(adapter.resolve('po', 'F3')!, vi.fn<typeof fetch>(async () => Response.json({})))).rejects.toThrow('Invalid 4chan board')
    await expect(read(adapter.resolve('po', 'F4')!, vi.fn<typeof fetch>(async () => Response.json({})))).rejects.toThrow('Invalid 4chan catalog')
    await expect(read(adapter.resolve('g/105076684', 'F5')!, vi.fn<typeof fetch>(async () => Response.json({ posts: {} })))).rejects.toThrow('Invalid 4chan thread')
  })

  it('decodes a 5ch board index, ranks subjects, and reads a thread', async () => {
    const adapter = inputSources.get('5ch')!
    expect(adapter.resolve('newsplus', 'F3')?.href).toBe('https://asahi.5ch.io/newsplus/subback.html')
    expect(adapter.resolve('newsplus', 'F4')?.href).toBe('https://asahi.5ch.io/newsplus/subject.txt')
    expect(adapter.resolve('newsplus/1793866866', 'F5')?.href).toBe('https://asahi.5ch.io/newsplus/dat/1793866866.dat')
    expect(adapter.resolve('other', 'F3')).toBeUndefined()
    expect(adapter.resolve('newsplus', 'F2')).toBeUndefined()
    const read = adapter.readFixed!
    const html = `<html><div id="trad">
      <a href="1793867572/l50">1:  Headline  (132)</a>
      <a href="bad/l50">skip</a>
      <a href="1793867573/l50"> </a>
    </div></html>`
    const board = await read(adapter.resolve('newsplus', 'F3')!, vi.fn<typeof fetch>(async () => new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })))
    expect(board).toEqual([{ id: '1793867572', title: 'Headline', url: 'https://asahi.5ch.io/test/read.cgi/newsplus/1793867572/' }])
    const subject = '1793866866.dat<>Low (1)\nnot a row\n1793867000.dat<>High (9)\n'
    const ranked = await read(adapter.resolve('newsplus', 'F4')!, vi.fn<typeof fetch>(async () => new Response(subject, { headers: { 'content-type': 'text/plain; charset=utf-8' } })))
    expect(ranked.map(item => item.id)).toEqual(['1793867000', '1793866866'])
    const dat = 'Name<><>2026/11/05(木) 17:21:06.83 ID:abc<>body<> Thread \nReply<><>2026/11/05(木) 17:22:00 ID:def<> Second <>\nshort\n'
    const posts = await read(adapter.resolve('newsplus/1793866866', 'F5')!, vi.fn<typeof fetch>(async () => new Response(dat, { headers: { 'content-type': 'text/plain; charset=utf-8' } })))
    expect(posts).toEqual([
      { id: '1793866866:1', title: 'Thread', url: 'https://asahi.5ch.io/test/read.cgi/newsplus/1793866866/1', publishedAt: '2026/11/05' },
      { id: '1793866866:2', title: 'Second', url: 'https://asahi.5ch.io/test/read.cgi/newsplus/1793866866/2', publishedAt: '2026/11/05' },
    ])
    await expect(read(new URL('https://asahi.5ch.io/newsplus/kako.html'), vi.fn())).rejects.toThrow('Invalid 5ch resource')
    await expect(read(adapter.resolve('newsplus', 'F3')!, vi.fn<typeof fetch>(async () => new Response('no', { status: 502 })))).rejects.toThrow('5ch returned HTTP 502')
    await expect(read(adapter.resolve('newsplus', 'F3')!, vi.fn<typeof fetch>(async () => new Response('Exception', { headers: { 'content-type': 'text/plain' } })))).rejects.toThrow('Invalid 5ch board')
    await expect(read(adapter.resolve('newsplus', 'F4')!, vi.fn<typeof fetch>(async () => new Response('Exception', { headers: { 'content-type': 'text/plain' } })))).rejects.toThrow('Invalid 5ch subject')
    await expect(read(adapter.resolve('newsplus/1793866866', 'F5')!, vi.fn<typeof fetch>(async () => new Response('plain', { headers: { 'content-type': 'text/plain; charset=utf-8' } })))).rejects.toThrow('Invalid 5ch thread')
    await expect(read(adapter.resolve('newsplus', 'F4')!, vi.fn<typeof fetch>(async () => new Response('179.dat<>X (1)', { headers: { 'content-type': 'text/plain; charset=euc-jp' } })))).rejects.toThrow('Invalid 5ch encoding')
  })
})
