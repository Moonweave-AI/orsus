import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b04.ts'

function parser(sourceName: string, flow: 'F1' | 'F3' | 'F4' | 'F5') {
  const parse = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parse) throw new Error(`Missing parser: ${sourceName}/${flow}`)
  return parse
}

describe('Ximalaya album lists', () => {
  const parse = parser('喜马拉雅', 'F1')

  it('keeps albums and drops malformed rows', () => {
    expect(parse(JSON.stringify({ ret: 200, data: { albums: [
      { albumId: 203355, albumTitle: ' 段子 ' },
      { albumId: '12', albumTitle: 'Text id' },
      { albumId: 0, albumTitle: 'Zero' },
      { albumTitle: 'Missing' },
      { albumId: 3, albumTitle: '   ' },
      null,
    ] } }))).toEqual([
      { id: '203355', title: '段子', url: 'https://www.ximalaya.com/album/203355' },
      { id: '12', title: 'Text id', url: 'https://www.ximalaya.com/album/12' },
    ])
  })

  it('rejects a document that is not an album list', () => {
    expect(() => parse('{}')).toThrow('Invalid Ximalaya albums')
    expect(() => parse('[]')).toThrow('Invalid Ximalaya albums')
    expect(() => parse('{"data":{"albums":{}}}')).toThrow('Invalid Ximalaya albums')
    expect(() => parse('not json')).toThrow('Invalid Ximalaya albums')
  })
})

describe('Ximalaya album episodes', () => {
  const source = inputSources.get('喜马拉雅')!

  it('resolves one album and rejects other ids', () => {
    expect(source.resolve('12891461', 'F5')?.href).toBe('https://mobile.ximalaya.com/mobile/v1/album/track?albumId=12891461&pageId=1&pageSize=20')
    expect(source.resolve('0', 'F5')).toBeUndefined()
    expect(source.resolve('abc', 'F5')).toBeUndefined()
    expect(source.resolve('12891461', 'F4')).toBeUndefined()
  })

  it('keeps tracks and drops malformed rows', () => {
    const parse = source.parse!
    const publishedAt = new Date(1722376800000).toISOString()
    expect(parse(JSON.stringify({ ret: 0, data: { list: [
      { trackId: 743973044, title: ' Story ', createdAt: 1722376800000 },
      { trackId: '9', title: 'Text' },
      { trackId: 1, title: '   ' },
      { title: 'Missing' },
    ] } }))).toEqual([
      { id: '743973044', title: 'Story', url: 'https://www.ximalaya.com/sound/743973044', publishedAt },
      { id: '9', title: 'Text', url: 'https://www.ximalaya.com/sound/9' },
    ])
  })

  it('rejects a document that is not a track list', () => {
    expect(() => source.parse!('{"ret":407}')).toThrow('Invalid Ximalaya tracks')
    expect(() => source.parse!('{"ret":0,"data":{}}')).toThrow('Invalid Ximalaya tracks')
    expect(() => source.parse!('nope')).toThrow('Invalid Ximalaya tracks')
  })
})

describe('Netease playlists, chart, and albums', () => {
  const recommended = parser('网易云音乐', 'F1')
  const category = parser('网易云音乐', 'F3')
  const chart = parser('网易云音乐', 'F4')
  const albums = parser('网易云音乐', 'F5')
  const publishedAt = new Date(1792137810070).toISOString()

  it('keeps recommended and category playlists and drops malformed rows', () => {
    expect(recommended(JSON.stringify({ code: 200, result: [
      { id: 1, name: ' Hot ', trackNumberUpdateTime: 1792137810070 },
      { id: 2 },
    ] }))).toEqual([{ id: '1', title: 'Hot', url: 'https://music.163.com/playlist?id=1', publishedAt }])
    expect(category(JSON.stringify({ playlists: [
      { id: 3, name: '华语', updateTime: 1792137810070 },
      { name: 'Missing' },
    ] }))).toEqual([{ id: '3', title: '华语', url: 'https://music.163.com/playlist?id=3', publishedAt }])
  })

  it('rejects a document that is not a playlist list', () => {
    expect(() => recommended('{"code":400,"result":[]}')).toThrow('Invalid Netease playlists')
    expect(() => recommended('{"code":200}')).toThrow('Invalid Netease playlists')
    expect(() => category('{"playlists":{}}')).toThrow('Invalid Netease playlists')
    expect(() => category('nope')).toThrow('Invalid Netease playlists')
  })

  it('keeps chart songs and new albums and drops malformed rows', () => {
    expect(chart(JSON.stringify({ result: { tracks: [
      { id: 3456047164, name: ' Song ', publishTime: 1792137810070 },
      { id: 2, name: 'Undated', publishTime: 'yesterday' },
      { id: 3 },
    ] } }))).toEqual([
      { id: '3456047164', title: 'Song', url: 'https://music.163.com/song?id=3456047164', publishedAt },
      { id: '2', title: 'Undated', url: 'https://music.163.com/song?id=2' },
    ])
    expect(albums(JSON.stringify({ albums: [
      { id: 407663617, name: ' 深夜 ', publishTime: 1792137810070 },
      { id: 1, name: '   ' },
    ] }))).toEqual([{ id: '407663617', title: '深夜', url: 'https://music.163.com/album?id=407663617', publishedAt }])
  })

  it('rejects a document that is not a chart or album list', () => {
    expect(() => chart('{"result":{}}')).toThrow('Invalid Netease chart')
    expect(() => chart('[]')).toThrow('Invalid Netease chart')
    expect(() => albums('{}')).toThrow('Invalid Netease albums')
    expect(() => albums('nope')).toThrow('Invalid Netease albums')
  })
})

describe('Gamersky article lists', () => {
  const parse = parser('游民星空', 'F5')

  it('keeps article links and drops repeats and off-site links', () => {
    const body = '({"status":"ok","body":"<a class=\\"tt\\" href=\\"https://www.gamersky.com/news/202611/2240367.shtml\\" title=\\" Hello &amp; Co \\"></a><a class=\\"tt\\" href=\\"https://evil.test/a.shtml\\" title=\\"Off\\"></a><a class=\\"tt\\" href=\\"https://www.gamersky.com/news/202611/2240367.shtml\\" title=\\"Dup\\"></a>"})'
    expect(parse(body)).toEqual([{ id: '2240367', title: 'Hello & Co', url: 'https://www.gamersky.com/news/202611/2240367.shtml' }])
  })

  it('rejects a document that is not an article list', () => {
    expect(() => parse('({"status":"err","body":"bad"})')).toThrow('Invalid Gamersky articles')
    expect(() => parse('{}')).toThrow('Invalid Gamersky articles')
    expect(() => parse('not json')).toThrow('Invalid Gamersky articles')
  })
})

describe('Gamersky community posts', () => {
  function page(rows: readonly unknown[], total = rows.length): string {
    return `(${JSON.stringify({ status: 'ok', body: JSON.stringify({ total, clubContextInfos: rows }) })})`
  }

  it('reads posts in the PC games forum and rejects the legacy news response', () => {
    const route = publicRoutes.find(item => item.sourceName === '游民星空' && item.flow === 'F3')
    if (!route?.parse) throw new Error('Missing Gamersky community route')
    const parse = route.parse
    expect(new URL(route.url).pathname).toBe('/club/api/getclubcontent')
    expect(JSON.parse(new URL(route.url).searchParams.get('jsondata') ?? '')).toMatchObject({ clubId: 116, topicId: 0 })
    const result = parse(page([
      { clubContextId: 100, clubId: 116, title: '圈子帖子', content: '摘要', createTime: '2026-11-06 09:15', gameId: 0 },
      { clubContextId: 101, clubId: 999, title: '别的圈子' },
      { clubContextId: 100, clubId: 116, title: '重复帖子' },
    ]))
    expect(result).toEqual([{
      id: '100', title: '圈子帖子', url: 'https://club.gamersky.com/activity/100?club=116',
      summary: '摘要', publishedAt: '2026-11-06T01:15:00.000Z',
    }])
    expect(parse(page([]))).toEqual([])
    expect(() => parse(page([], 12))).toThrow('Invalid Gamersky community posts')
    expect(() => parse('({"status":"ok","body":"<a>News article</a>"})')).toThrow('Invalid Gamersky community posts')
  })

  it('allows only official forum and topic selectors and validates topic membership', async () => {
    const adapter = inputSources.get('游民星空')
    if (!adapter?.readFixed) throw new Error('Missing Gamersky community selector')
    expect(adapter.resolve('https://outside.example/topic/1177', 'F3')).toBeUndefined()
    expect(adapter.resolve('https://club.gamersky.com/topic/1177?type=all', 'F3')).toBeUndefined()
    expect(adapter.resolve('116', 'F5')).toBeUndefined()
    const url = adapter.resolve('https://club.gamersky.com/topic/1177', 'F3')
    if (!url) throw new Error('Missing Gamersky topic URL')
    expect(JSON.parse(url.searchParams.get('jsondata') ?? '')).toMatchObject({ clubId: 0, topicId: 1177 })
    const response = page([
      { clubContextId: 200, clubId: 211, gameId: 1, topics: [{ topicId: 1177 }], content: '主题评测' },
      { clubContextId: 201, clubId: 211, gameId: 0, topicId: 3, content: '无关主题' },
    ])
    await expect(adapter.readFixed(url, async () => new Response(response))).resolves.toEqual([
      { id: '200', title: '主题评测', url: 'https://ku.gamersky.com/review/activity/200', summary: '主题评测' },
    ])
  })
})

describe('Flarum discussions', () => {
  const source = inputSources.get('Flarum论坛通用')!

  it('resolves latest, top, posts, tags, and authors', () => {
    expect(source.resolve('https://discuss.flarum.org', 'F3')?.href).toBe('https://discuss.flarum.org/api/discussions?page%5Blimit%5D=20')
    const top = source.resolve('https://discuss.flarum.org/', 'F4')!
    expect(top.searchParams.get('sort')).toBe('-commentCount')
    expect(source.resolve('https://discuss.flarum.org', 'F5')?.pathname).toBe('/api/posts')
    expect(source.resolve('https://discuss.flarum.org/t/off-topic', 'F3')?.searchParams.get('filter[tag]')).toBe('off-topic')
    expect(source.resolve('https://discuss.flarum.org/u/luceos/', 'F5')?.searchParams.get('filter[author]')).toBe('luceos')
    expect(source.resolve('https://discuss.flarum.org/t/off-topic', 'F4')).toBeUndefined()
    expect(source.resolve('http://discuss.flarum.org', 'F3')).toBeUndefined()
    expect(source.resolve('https://user:pw@discuss.flarum.org', 'F3')).toBeUndefined()
    expect(source.resolve('https://discuss.flarum.org:8443', 'F3')).toBeUndefined()
    expect(source.resolve('https://discuss.flarum.org/?q=1', 'F3')).toBeUndefined()
    expect(source.resolve('https://discuss.flarum.org/u/../x', 'F5')).toBeUndefined()
  })

  it('reads discussions and posts and drops malformed rows', async () => {
    const discussions = JSON.stringify({ data: [
      { id: '187', attributes: { title: ' Word ', slug: '187-word', lastPostedAt: '2026-10-23T17:25:56+00:00' } },
      { id: '2', attributes: { title: 'Bad slug', slug: '../x' } },
      { id: 'x', attributes: { title: 'Bad id', slug: 'ok' } },
    ] })
    const posts = JSON.stringify({
      data: [
        { id: '4', attributes: { number: 1, createdAt: '2014-12-22T18:51:25+00:00' }, relationships: { discussion: { data: { type: 'discussions', id: '4' } } } },
        { id: '5', attributes: { number: 2 }, relationships: { discussion: { data: { id: 'missing' } } } },
        { id: '6', attributes: { number: 'no' } },
      ],
      included: [
        { type: 'discussions', id: '4', attributes: { title: 'Install', slug: '4-install' } },
        { type: 'users', id: '8', attributes: { username: 'UTAlan' } },
      ],
    })
    const read = source.read!
    expect(await read(new URL('https://discuss.flarum.org/api/discussions'), async () => discussions)).toEqual([
      { id: '187', title: 'Word', url: 'https://discuss.flarum.org/d/187-word', publishedAt: '2026-10-23T17:25:56+00:00' },
    ])
    expect(await read(new URL('https://discuss.flarum.org/api/posts'), async () => posts)).toEqual([
      { id: '4', title: 'Install', url: 'https://discuss.flarum.org/d/4-install/1', publishedAt: '2014-12-22T18:51:25+00:00' },
    ])
    await expect(read(new URL('https://discuss.flarum.org/api/discussions'), async () => '{}')).rejects.toThrow('Invalid Flarum discussions')
    await expect(read(new URL('https://discuss.flarum.org/api/posts'), async () => 'nope')).rejects.toThrow('Invalid Flarum posts')
  })
})

describe('Niconico tag videos', () => {
  const source = inputSources.get('Niconico')!

  it('resolves a tag and rejects other queries', () => {
    const url = source.resolve('ゲーム', 'F3')!
    expect(url.origin).toBe('https://snapshot.search.nicovideo.jp')
    expect(url.searchParams.get('q')).toBe('ゲーム')
    expect(url.searchParams.get('targets')).toBe('tagsExact')
    expect(url.searchParams.get('_context')).toBe('cantilune')
    expect(source.resolve('a/b', 'F3')).toBeUndefined()
    expect(source.resolve('ゲーム', 'F4')).toBeUndefined()
  })

  it('keeps videos and drops malformed rows', () => {
    expect(source.parse!(JSON.stringify({ meta: { status: 200 }, data: [
      { contentId: 'sm9', title: ' Video ', startTime: '2007-03-06T00:33:00+09:00' },
      { contentId: 'bad', title: 'No' },
      { contentId: 'sm10' },
    ] }))).toEqual([{ id: 'sm9', title: 'Video', url: 'https://www.nicovideo.jp/watch/sm9', publishedAt: '2007-03-06T00:33:00+09:00' }])
  })

  it('rejects a document that is not a video list', () => {
    expect(() => source.parse!('{"meta":{"status":400},"data":[]}')).toThrow('Invalid Niconico videos')
    expect(() => source.parse!('{"meta":{"status":200}}')).toThrow('Invalid Niconico videos')
    expect(() => source.parse!('nope')).toThrow('Invalid Niconico videos')
  })
})

describe('AUR package info', () => {
  const source = inputSources.get('AUR')!

  it('resolves a package name and rejects other ids', () => {
    expect(source.resolve('yay', 'F2')?.href).toBe('https://aur.archlinux.org/rpc/v5/info?arg[]=yay')
    expect(source.resolve('Yay', 'F2')).toBeUndefined()
    expect(source.resolve('../yay', 'F2')).toBeUndefined()
    expect(source.resolve('yay', 'F5')).toBeUndefined()
  })

  it('keeps the current version and drops malformed rows', () => {
    const publishedAt = new Date(1582188129 * 1000).toISOString()
    expect(source.parse!(JSON.stringify({ version: 5, type: 'multiinfo', resultcount: 3, results: [
      { Name: 'yay', Version: '13.1.0-1', Description: ' helper ', LastModified: 1582188129 },
      { Name: 'Bad Name', Version: '1' },
      { Name: 'ok', Version: '../x' },
    ] }))).toEqual([{
      id: 'yay:13.1.0-1', title: 'yay 13.1.0-1', url: 'https://aur.archlinux.org/packages/yay', publishedAt, summary: 'helper',
    }])
  })

  it('rejects an error document', () => {
    expect(() => source.parse!('{"type":"error","results":[]}')).toThrow('Invalid AUR package')
    expect(() => source.parse!('{}')).toThrow('Invalid AUR package')
    expect(() => source.parse!('nope')).toThrow('Invalid AUR package')
  })
})

describe('F-Droid package versions', () => {
  const source = inputSources.get('F-Droid')!

  it('resolves an application id and rejects other ids', () => {
    expect(source.resolve('org.fdroid.fdroid', 'F2')?.href).toBe('https://f-droid.org/api/v1/packages/org.fdroid.fdroid')
    expect(source.resolve('not a name', 'F2')).toBeUndefined()
    expect(source.resolve('org..fdroid', 'F2')).toBeUndefined()
    expect(source.resolve('org.fdroid.fdroid', 'F5')).toBeUndefined()
  })

  it('keeps versions and drops malformed rows', () => {
    expect(source.parse!(JSON.stringify({ packageName: 'org.fdroid.fdroid', packages: [
      { versionName: '2.0.2', versionCode: 2000052 },
      { versionName: '   ', versionCode: 1 },
      { versionCode: 2 },
    ] }))).toEqual([{ id: '2000052', title: 'org.fdroid.fdroid 2.0.2', url: 'https://f-droid.org/packages/org.fdroid.fdroid' }])
  })

  it('rejects a document that is not a version list', () => {
    expect(() => source.parse!('{"packageName":"org.fdroid.fdroid"}')).toThrow('Invalid F-Droid versions')
    expect(() => source.parse!('{"packageName":"not-a-name","packages":[]}')).toThrow('Invalid F-Droid versions')
    expect(() => source.parse!('nope')).toThrow('Invalid F-Droid versions')
  })
})
