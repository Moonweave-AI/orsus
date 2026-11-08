import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b15.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)

const calendar = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:cn-new-year\nSUMMARY:元旦\nDTSTART;VALUE=DATE:20270101\nURL:https://www.officeholidays.com/countries/china\nEND:VEVENT\nBEGIN:VEVENT\nUID:missing-title\nDTSTART:20270102\nEND:VEVENT\nBEGIN:broken\nEND:VCALENDAR'
const notionPage = '3fc68770-b51e-81d9-a032-de545a4f24be'

describe('wave 2 group b15 public feeds', () => {
  it('parses a public holiday calendar and drops an event without a summary', () => {
    const parse = route('公开日历ICS', 'F5')!.parse!
    expect(parse(calendar)).toEqual([
      { id: 'cn-new-year', title: '元旦', url: 'https://www.officeholidays.com/countries/china', publishedAt: '20270101' },
    ])
    expect(parse('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:bare\nSUMMARY:春节\nURL:http://example.com/x\nEND:VEVENT')).toEqual([{ id: 'bare', title: '春节' }])
    expect(() => parse('<html></html>')).toThrow('Invalid public calendar')
    expect(() => parse('not json')).toThrow('Invalid public calendar')
  })

  it('resolves a public holiday calendar id and reads it', async () => {
    const adapter = inputSources.get('公开日历ICS')!
    const url = adapter.resolve('zh.china#holiday@group.v.calendar.google.com', 'F2')
    expect(url?.href).toBe('https://calendar.google.com/calendar/ical/zh.china%23holiday%40group.v.calendar.google.com/public/basic.ics')
    expect(adapter.resolve('zh.china#holiday@group.v.calendar.google.com', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://example.com', 'F2')).toBeUndefined()
    expect(adapter.resolve('../zh.china#holiday@group.v.calendar.google.com', 'F2')).toBeUndefined()
    expect(await adapter.readFixed!(url!, async () => new Response(calendar, { status: 200 }))).toEqual([
      { id: 'cn-new-year', title: '元旦', url: 'https://www.officeholidays.com/countries/china', publishedAt: '20270101' },
    ])
    await expect(adapter.readFixed!(url!, async () => new Response('', { status: 404 }))).rejects.toThrow('Public calendar returned HTTP 404')
    await expect(adapter.readFixed!(url!, async () => new Response('nope', { status: 200 }))).rejects.toThrow('Invalid public calendar')
  })

  it('parses MangoTV recommendations, rank, and updates', () => {
    const recommend = route('芒果TV', 'F1')!.parse!
    const rank = route('芒果TV', 'F4')!.parse!
    const updates = route('芒果TV', 'F5')!.parse!
    expect(recommend(JSON.stringify({ data: [
      { clipId: 914227, videoId: 24718369, title: ' 真心话 ', name: 'unused', desc: '2026-10-30期' },
      { clipId: 10001, videoId: 10002, name: ' 只有名字 ' },
      { clipId: 914227, videoId: 3, title: ' ' },
      { title: 'missing ids' },
      'row',
    ] }))).toEqual([
      { id: '24718369', title: '真心话', url: 'https://www.mgtv.com/b/914227/24718369.html', publishedAt: '2026-10-30' },
      { id: '10002', title: '只有名字', url: 'https://www.mgtv.com/b/10001/10002.html' },
    ])
    expect(rank(JSON.stringify({ data: { list: [
      { id: 10563258, clipId: 645759, clipName: ' 歌手 ', dtime: '20240905' },
      { id: 2, clipId: 1.5, clipName: 'bad' },
      { id: 3, clipName: 'missing clip' },
      'row',
    ] } }))).toEqual([{ id: '10563258', title: '歌手', url: 'https://www.mgtv.com/b/645759/', publishedAt: '20240905' }])
    expect(updates(JSON.stringify({ data: { hitDocs: [
      { clipId: '896231', title: ' 披荆斩棘 ', se_updateTime: '2026-11-04 16:33:15' },
      { clipId: 'bad', title: 'no' },
      { clipId: '896231', title: ' ' },
    ] } }))).toEqual([{ id: '896231', title: '披荆斩棘', url: 'https://www.mgtv.com/b/896231/', publishedAt: '2026-11-04 16:33:15' }])
    expect(() => recommend('{}')).toThrow('Invalid MangoTV recommendations')
    expect(() => recommend('[]')).toThrow('Invalid MangoTV recommendations')
    expect(() => rank('{"data":{}}')).toThrow('Invalid MangoTV rank')
    expect(() => updates('{"data":{"hitDocs":{}}}')).toThrow('Invalid MangoTV updates')
  })

  it('resolves a MangoTV collection and rejects other ids', async () => {
    const adapter = inputSources.get('芒果TV')!
    expect(adapter.resolve('645759', 'F2')?.href).toBe('https://pcweb.api.mgtv.com/variety/showlist?allowedRC=1&platform=1&collection_id=645759&page=1&size=20&_support=10000000')
    expect(adapter.resolve('645759', 'F5')).toBeUndefined()
    expect(adapter.resolve('12', 'F2')).toBeUndefined()
    expect(adapter.resolve('../645759', 'F2')).toBeUndefined()
    const body = JSON.stringify({ data: { list: [
      { video_id: '21533726', t1: ' 舞台纯享 ', url: '/b/645759/21533726.html', ts: '2024-08-09 00:34:02.0' },
      { video_id: '1', t1: 'relative', url: 'https://example.com/video' },
      { t1: 'missing' },
    ] } })
    expect(await adapter.readFixed!(adapter.resolve('645759', 'F2')!, async () => new Response(body, { status: 200 }))).toEqual([
      { id: '21533726', title: '舞台纯享', url: 'https://www.mgtv.com/b/645759/21533726.html', publishedAt: '2024-08-09 00:34:02.0' },
    ])
    await expect(adapter.readFixed!(adapter.resolve('645759', 'F2')!, async () => new Response('', { status: 502 }))).rejects.toThrow('MangoTV episodes returned HTTP 502')
    expect(() => adapter.parse!('{"data":{}}')).toThrow('Invalid MangoTV episodes')
  })

  it('parses Zhihu salt recommendations and album updates', () => {
    const feed = route('知乎盐选', 'F1')!.parse!
    const albums = route('知乎盐选', 'F5')!.parse!
    expect(feed(JSON.stringify({ data: [
      { data: { view_data: { id: '1171121073046405120', url: 'https://www.zhihu.com/market/paid_column/1/section/1171121073046405120', sku: { title: ' 逆转糖尿病 ', sku_id: '1171093167016738816', url: 'http://zhihu.com/insecure' } } } },
      { data: { view_data: { sku: { title: '只有商品', sku_id: '939493346654281728', url: 'https://www.zhihu.com/remix/albums/939493346654281728' } } } },
      { data: { view_data: { id: '12345678', sku: { title: ' ' } } } },
      { data: { view_data: {} } },
      'row',
    ] }))).toEqual([
      { id: '1171121073046405120', title: '逆转糖尿病', url: 'https://www.zhihu.com/market/paid_column/1/section/1171121073046405120' },
      { id: '939493346654281728', title: '只有商品', url: 'https://www.zhihu.com/remix/albums/939493346654281728' },
    ])
    expect(albums(JSON.stringify({ data: [
      { id: '933668753932181504', title: ' 理解人性 ' },
      { id: 'short', title: 'no' },
      { title: 'missing' },
    ] }))).toEqual([{ id: '933668753932181504', title: '理解人性', url: 'https://www.zhihu.com/remix/albums/933668753932181504' }])
    expect(() => feed('{"data":{}}')).toThrow('Invalid Zhihu salt feed')
    expect(() => feed('not-json')).toThrow('Invalid Zhihu salt feed')
    expect(() => albums('[]')).toThrow('Invalid Zhihu salt albums')
  })

  it('reads the explicitly selected public Notion page and its visible text', async () => {
    const edited = 1_792_285_137_128
    const child = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
    const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
    const adapter = inputSources.get('Notion公开主页')!
    const url = adapter.resolve(notionPage, 'F5')!
    expect(route('Notion公开主页', 'F5')).toBeUndefined()
    expect(url.href).toBe(`https://www.notion.so/api/v3/loadPageChunk?pageId=${notionPage}`)
    expect(adapter.resolve(notionPage, 'F2')?.href).toBe(url.href)
    expect(adapter.resolve('../' + notionPage, 'F5')).toBeUndefined()
    const body = { recordMap: { block: {
      [notionPage]: { value: { role: 'reader', value: { type: 'page', id: notionPage, properties: { title: [[' Week ']] },
        last_edited_time: edited, content: [child, other] } } },
      [child]: { value: { id: child, parent_id: notionPage, type: 'text', properties: { title: [['Page text']] } } },
      [other]: { value: { id: other, parent_id: child, type: 'text', properties: { title: [['Unrelated text']] } } },
    } } }
    expect(await adapter.readFixed!(url, async (_, init) => {
      expect(init?.method).toBe('POST')
      expect(jsonObject(init?.body).pageId).toBe(notionPage)
      return Response.json(body)
    })).toEqual([{
      id: notionPage, title: 'Week', url: 'https://www.notion.so/3fc68770b51e81d9a032de545a4f24be',
      publishedAt: new Date(edited).toISOString(), content: { text: 'Page text', format: 'text' },
    }])
    await expect(adapter.readFixed!(url, async () => Response.json({ recordMap: { block: { [other]: body.recordMap.block[other] } } })))
      .rejects.toThrow('Selected Notion public page is unavailable')
    await expect(adapter.readFixed!(url, async () => new Response('', { status: 401 }))).rejects.toThrow('Notion public page returned HTTP 401')
  })
})

function jsonValue(body: RequestInit['body']): unknown {
  return JSON.parse(requestBody(body))
}

function jsonObject(body: RequestInit['body']): Record<string, unknown> {
  const value = jsonValue(body)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON request object')
  return value as Record<string, unknown>
}

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a captured text request body')
  return body
}
