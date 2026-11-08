import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b17.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)!

describe('b17 public parsers', () => {
  it('keeps Dongchedi hot series and sales rows, and drops malformed ones', () => {
    const series = route('懂车帝', 'F1').parse!
    expect(series(JSON.stringify({ status: 0, data: { series: [
      { id: 20154, outter_name: ' 星愿 ' },
      { id: 0, outter_name: 'Zero' },
      { id: 12, outter_name: ' ' },
    ] } }))).toEqual([{ id: '20154', title: '星愿', url: 'https://www.dongchedi.com/auto/series/20154' }])
    expect(() => series('{"status":1,"data":{"series":[]}}')).toThrow('Invalid Dongchedi series')
    const rank = route('懂车帝', 'F4').parse!
    expect(rank(JSON.stringify({ status: 0, data: { list: [
      { series_id: 4363, series_name: ' Model Y ' },
      { series_id: 'nope', series_name: 'Bad' },
    ] } }))).toEqual([{ id: '4363', title: 'Model Y', url: 'https://www.dongchedi.com/auto/series/4363' }])
    expect(() => rank('{"status":0,"data":{}}')).toThrow('Invalid Dongchedi rank')
    expect(route('懂车帝', 'F1').url).not.toBe(route('懂车帝', 'F4').url)
    expect(route('懂车帝', 'F4').url).not.toContain('rsshub.app')
  })

  it('selects one Dongchedi brand and posts the form body', async () => {
    const adapter = inputSources.get('懂车帝')!
    const url = adapter.resolve('63', 'F3')!
    expect(url.searchParams.get('brand')).toBe('63')
    expect(adapter.resolve('0', 'F3')).toBeUndefined()
    expect(adapter.resolve('63', 'F1')).toBeUndefined()
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ status: 0, data: { series: [{ id: 4363, outter_name: 'Model Y' }] } }))
    expect(await adapter.readFixed!(url, fetch)).toEqual([{ id: '4363', title: 'Model Y', url: 'https://www.dongchedi.com/auto/series/4363' }])
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: 'brand=63&page=1&limit=20' })
    fetch.mockResolvedValueOnce(new Response('no', { status: 403 }))
    await expect(adapter.readFixed!(url, fetch)).rejects.toThrow('Dongchedi series returned HTTP 403')
    await expect(adapter.readFixed!(new URL('https://www.dongchedi.com/motor/pc/car/brand/select_series_v2'), fetch)).rejects.toThrow('Invalid Dongchedi brand')
  })

  it('keeps Kugou songs with a mixsong URL and drops the rest', () => {
    const song = { album_audio_id: 979315973, songname: ' 心湖 ', song_url: 'https://m.kugou.com/mixsong/g7251h15.html', addtime: '2021-12-25 22:00:00' }
    expect(route('酷狗音乐', 'F1').parse!(JSON.stringify({ data: [song, { songname: 'Offsite', song_url: 'https://evil.test/a', album_audio_id: 1 }] }))).toEqual([{
      id: '979315973', title: '心湖', url: song.song_url, publishedAt: '2021-12-25 22:00:00',
    }])
    expect(() => route('酷狗音乐', 'F1').parse!('{}')).toThrow('Invalid Kugou new songs')
    expect(route('酷狗音乐', 'F4').url).toBe('https://www.kugou.com/yy/rank/home/1-8888.html')
    expect(() => route('酷狗音乐', 'F4').parse!('{"songs":{}}')).toThrow('Kugou did not return the TOP500 chart')
    const singer = inputSources.get('酷狗音乐')!
    expect(singer.resolve('3520', 'F5')?.href).toBe('https://mobiles.kugou.com/api/v3/singer/song?singerid=3520&page=1&pagesize=20&plat=0')
    expect(singer.resolve('3520', 'F4')).toBeUndefined()
    expect(singer.parse!(JSON.stringify({ data: { info: [
      { album_audio_id: 40457035, filename: ' 周杰伦 - 兰亭序 ', publish_date: '2011-02-02' },
      { album_audio_id: 1, filename: ' ' },
    ] } }))).toEqual([{ id: '40457035', title: '周杰伦 - 兰亭序', url: 'https://www.kugou.com/mixsong/40457035.html', publishedAt: '2011-02-02' }])
    expect(() => singer.parse!('{"data":{}}')).toThrow('Invalid Kugou singer songs')
  })

  it('keeps Mfuns section, hot, and author posts on their own documents', () => {
    const post = { id: 125081, title: ' 黑暗集会 ', type: 0, published_at: 1700000000 }
    const video = { id: 63813, title: '轻音', type: 1 }
    expect(route('ACG喵站', 'F3').parse!(JSON.stringify({ code: 1, data: { list: [post, { id: 1, title: 'Nope', type: 9 }] } }))).toEqual([{
      id: '125081', title: '黑暗集会', url: 'https://www.mfuns.net/article/125081', publishedAt: '2023-11-14T22:13:20.000Z',
    }])
    expect(() => route('ACG喵站', 'F3').parse!('{"code":1,"data":{}}')).toThrow('Invalid Mfuns section')
    expect(route('ACG喵站', 'F4').parse!(JSON.stringify({ code: 1, data: { hots: [video] } }))).toEqual([{
      id: '63813', title: '轻音', url: 'https://www.mfuns.net/video/63813',
    }])
    expect(() => route('ACG喵站', 'F4').parse!('{"code":0}')).toThrow('Invalid Mfuns hot posts')
    const author = inputSources.get('ACG喵站')!
    expect(author.resolve('9140', 'F5')?.href).toBe('https://api.mfuns.net/v1/article/user_list?user_id=9140&aid=0&size=20')
    expect(author.resolve('9140', 'F3')).toBeUndefined()
    expect(author.parse!(JSON.stringify({ code: 1, data: [post] }))).toEqual([{
      id: '125081', title: '黑暗集会', url: 'https://www.mfuns.net/article/125081', publishedAt: '2023-11-14T22:13:20.000Z',
    }])
    expect(() => author.parse!('{"code":1,"data":{"list":[]}}')).toThrow('Invalid Mfuns articles')
    expect(route('ACG喵站', 'F3').url).not.toBe(route('ACG喵站', 'F4').url)
  })

  it('keeps 3839 hot games and rejects a document without the rank html', () => {
    const parse = route('好游快爆', 'F4').parse!
    const html = [
      '<div class="game-item num1"><a href="//www.3839.com/a/151743.htm"></a><span class="sp-name"> 三角洲行动 </span></div>',
      '<div class="game-item"><a href="//www.3839.com/a/0.htm"></a><span class="sp-name">Zero</span></div>',
    ].join('')
    expect(parse(JSON.stringify({ code: 100, html }))).toEqual([{ id: '151743', title: '三角洲行动', url: 'https://www.3839.com/a/151743.htm' }])
    expect(() => parse('{"code":0,"html":""}')).toThrow('Invalid 3839 rank')
    expect(route('好游快爆', 'F4').url).not.toContain('rsshub.app')
  })
})
