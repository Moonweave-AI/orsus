import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b14.ts'

const radio = publicRoutes.find(route => route.sourceName === 'QQ音乐' && route.flow === 'F1')!
const hot = publicRoutes.find(route => route.sourceName === 'QQ音乐' && route.flow === 'F4')!
const newest = publicRoutes.find(route => route.sourceName === 'QQ音乐' && route.flow === 'F5')!
const skland = publicRoutes.find(route => route.sourceName === '森空岛')!
const neurips = publicRoutes.find(route => route.sourceName === 'NeurIPS Proceedings')!
const scholar = publicRoutes.find(route => route.sourceName === 'Scholar Inbox')!
const qq = inputSources.get('QQ音乐')!
const kuro = inputSources.get('库街区')!
const binance = inputSources.get('Binance Square')!

describe('wave 2 group b14 public feeds', () => {
  it('parses QQ Music charts and the hot radio group', () => {
    expect(hot.url).not.toBe(newest.url)
    expect(publicRoutes.every(route => !route.url.includes('rsshub.app'))).toBe(true)
    const chart = JSON.stringify({ code: 0, songlist: [
      { data: { songmid: '00255MYE3GNkZF', songname: ' Hong Kong ' } },
      { data: { songmid: 'short', songname: 'Skipped' } },
      { songname: 'Missing' },
    ] })
    expect(hot.parse!(chart)).toEqual([{ id: '00255MYE3GNkZF', title: 'Hong Kong', url: 'https://y.qq.com/n/ryqq/songDetail/00255MYE3GNkZF' }])
    expect(newest.parse!(JSON.stringify({ code: 0, songlist: [] }))).toEqual([])
    expect(radio.parse!(JSON.stringify({ code: 0, data: { data: { groupList: [
      { name: '曲风', radioList: [{ radioId: '1', radioName: 'Jazz' }] },
      { name: '热门', radioList: [{ radioId: '99', radioName: ' 个性电台 ' }, { radioId: '0', radioName: 'Bad' }, { radioName: 'No id' }] },
      { name: '主题' },
    ] } } }))).toEqual([{ id: '99', title: '个性电台', url: 'https://y.qq.com/n/ryqq/radio/99' }])
    expect(() => hot.parse!('nope')).toThrow('Invalid QQ Music chart')
    expect(() => hot.parse!('{}')).toThrow('Invalid QQ Music chart')
    expect(() => radio.parse!('{}')).toThrow('Invalid QQ Music radio')
  })

  it('parses Skland games, NeurIPS papers, and Scholar Inbox conferences', () => {
    expect(skland.parse!(JSON.stringify({ code: 0, data: { list: [
      { game: { gameId: 1, name: ' 明日方舟 ', description: ' 讨论区 ' } },
      { game: { gameId: 2, name: '终末地', description: '终末地' } },
      { game: { gameId: 1.5, name: 'Bad' } },
      { game: { name: 'Missing' } },
    ] } }))).toEqual([
      { id: '1', title: '明日方舟', url: 'https://www.skland.com/?gameId=1', summary: '讨论区' },
      { id: '2', title: '终末地', url: 'https://www.skland.com/?gameId=2' },
    ])
    const paper = '<a title="paper title" href="/paper_files/paper/2025/hash/04440b43c10100305d21cdeb60262e98-Abstract-Creative_AI_Track.html">Gaze &quot;Stars&quot;</a>'
    const blank = '<a title="paper title" href="/paper_files/paper/2025/hash/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-Abstract-Creative_AI_Track.html"> </a>'
    expect(neurips.parse!(`${paper}${blank}`)).toEqual([{
      id: '04440b43c10100305d21cdeb60262e98', title: 'Gaze "Stars"',
      url: 'https://proceedings.neurips.cc/paper_files/paper/2025/hash/04440b43c10100305d21cdeb60262e98-Abstract-Creative_AI_Track.html',
    }])
    expect(neurips.parse!('<a title="paper title" href="/nope">Hi</a>')).toEqual([])
    expect(scholar.parse!(JSON.stringify({ conferences: [
      { conference_id: 1, full_title: ' CVPR ', conference_url: 'cvpr/2023', start_date: '18-06-2023' },
      { conference_id: 18, full_title: 'ECCV', conference_url: 'eccv/2026', start_date: '2026-09-08' },
      { conference_id: 3, full_title: 'Undated', conference_url: 'iccv/2025', start_date: 'soon' },
      { conference_id: 9, full_title: 'Bad path', conference_url: 'https://example.com' },
      { conference_id: 123456789, full_title: 'Too long', conference_url: 'aaai/2026' },
    ] }))).toEqual([
      { id: '18', title: 'ECCV', url: 'https://www.scholar-inbox.com/conference/eccv/2026', publishedAt: '2026-09-08' },
      { id: '1', title: 'CVPR', url: 'https://www.scholar-inbox.com/conference/cvpr/2023', publishedAt: '2023-06-18' },
      { id: '3', title: 'Undated', url: 'https://www.scholar-inbox.com/conference/iccv/2025' },
    ])
    expect(scholar.parse!(JSON.stringify({ conferences: [] }))).toEqual([])
    expect(() => skland.parse!('[]')).toThrow('Invalid Skland games')
    expect(() => neurips.parse!('<html></html>')).toThrow('Invalid NeurIPS proceedings')
    expect(() => scholar.parse!('{}')).toThrow('Invalid Scholar Inbox conferences')
  })

  it('parses Binance Square posts and drops a post without text', () => {
    expect(binance.parse!(JSON.stringify({ code: '000000', data: { contents: [
      { id: 362764270277838, title: '', bodyTextOnly: ' 健身靠自己 ', createTime: 1_788_456_695_000 },
      { id: '9', title: 'Named', createTime: 1 },
      { id: 0, title: 'Zero' },
    ] } }))).toEqual([
      { id: '362764270277838', title: '健身靠自己', url: 'https://www.binance.com/en/square/post/362764270277838', publishedAt: '2026-09-03T17:31:35.000Z' },
      { id: '9', title: 'Named', url: 'https://www.binance.com/en/square/post/9' },
    ])
    expect(() => binance.parse!('{"code":"000002"}')).toThrow('Invalid Binance Square posts')
  })

  it('resolves selected resources and reads singer songs and game events', async () => {
    expect(qq.resolve('0025NhlN2yWrP4', 'F2')?.href).toBe('https://u.y.qq.com/cgi-bin/musicu.fcg?singermid=0025NhlN2yWrP4')
    expect(qq.resolve('short', 'F2')).toBeUndefined()
    expect(qq.resolve('0025NhlN2yWrP4', 'F5')).toBeUndefined()
    expect(kuro.resolve('2', 'F3')?.searchParams.get('gameId')).toBe('2')
    expect(kuro.resolve('4', 'F3')).toBeUndefined()
    expect(kuro.resolve('3', 'F5')).toBeUndefined()
    expect(binance.resolve('cz', 'F5')?.href).toBe('https://www.binance.com/bapi/composite/v2/friendly/pgc/content/queryUserProfilePageContentsWithFilter?username=cz&timeOffset=-1&pageSize=20')
    expect(binance.resolve('a/b', 'F5')).toBeUndefined()
    expect(binance.resolve('cz', 'F4')).toBeUndefined()

    const singer = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      code: 0, req_1: { code: 0, data: { songList: [
        { songInfo: { mid: '0039MnYb0qxYhV', name: ' 晴天 ', time_public: '2003-07-31' } },
        { songInfo: { mid: '0039MnYb0qxYhV', name: 'Undated', time_public: 'July' } },
        { songInfo: { mid: 'bad', name: 'Skip' } },
      ] } },
    }))
    expect(await qq.readFixed!(qq.resolve('0025NhlN2yWrP4', 'F2')!, singer)).toEqual([
      { id: '0039MnYb0qxYhV', title: '晴天', url: 'https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV', publishedAt: '2003-07-31' },
      { id: '0039MnYb0qxYhV', title: 'Undated', url: 'https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV' },
    ])
    const body: unknown = JSON.parse(requestBody(singer.mock.calls[0]?.[1]?.body))
    expect(body).toMatchObject({ req_1: { param: { singerMid: '0025NhlN2yWrP4', order: 0, num: 20 } } })
    singer.mockResolvedValueOnce(Response.json({ code: 0, req_1: { code: 1 } }))
    await expect(qq.readFixed!(qq.resolve('0025NhlN2yWrP4', 'F2')!, singer)).rejects.toThrow('Invalid QQ Music singer')
    singer.mockResolvedValueOnce(new Response('no', { status: 503 }))
    await expect(qq.readFixed!(qq.resolve('0025NhlN2yWrP4', 'F2')!, singer)).rejects.toThrow('QQ Music returned HTTP 503')
    const badSinger = new URL('https://u.y.qq.com/cgi-bin/musicu.fcg')
    await expect(qq.readFixed!(badSinger, singer)).rejects.toThrow('Invalid QQ Music singer')

    const events = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ code: 200, data: { list: [
      { postId: '1565791611780308992', postTitle: ' 共伞听秋雨 ', gameId: 3, publishTime: 1_793_444_400_000 },
      { postId: '88', postTitle: '战双', gameId: 2, publishTime: 10 },
      { postId: '89', postTitle: 'Other', gameId: 9 },
      { postId: '0', postTitle: 'Zero', gameId: 3 },
    ] } }))
    expect(await kuro.readFixed!(kuro.resolve('3', 'F3')!, events)).toEqual([
      { id: '1565791611780308992', title: '共伞听秋雨', url: 'https://www.kurobbs.com/mc/post/1565791611780308992', publishedAt: '2026-10-31T11:00:00.000Z' },
      { id: '88', title: '战双', url: 'https://www.kurobbs.com/pns/post/88' },
    ])
    expect(requestBody(events.mock.calls[0]?.[1]?.body)).toBe('pageIndex=1&pageSize=20&gameId=3')
    events.mockResolvedValueOnce(new Response('no', { status: 502 }))
    await expect(kuro.readFixed!(kuro.resolve('2', 'F3')!, events)).rejects.toThrow('Kuro returned HTTP 502')
    events.mockResolvedValueOnce(Response.json({ code: 102 }))
    await expect(kuro.readFixed!(kuro.resolve('2', 'F3')!, events)).rejects.toThrow('Invalid Kuro events')
    const badGame = new URL('https://api.kurobbs.com/forum/companyEvent/findEventList')
    await expect(kuro.readFixed!(badGame, events)).rejects.toThrow('Invalid Kuro game')
  })
})

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a text request body')
  return body
}
