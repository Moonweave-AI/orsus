import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a20.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)

describe('wave 1 group a20 public feeds', () => {
  it('parses Douban recommendations and rejects a document without subjects', () => {
    const parse = route('豆瓣', 'F1')!.parse!
    expect(parse(JSON.stringify({ subjects: [
      { title: ' 黑球 ', url: 'https://movie.douban.com/subject/12/' },
      { title: 'External', url: 'https://example.com/subject/12/' },
      { title: ' ', url: 'https://movie.douban.com/subject/13/' },
    ] }))).toEqual([{ id: '12', title: '黑球', url: 'https://movie.douban.com/subject/12/' }])
    expect(() => parse('{}')).toThrow('Invalid Douban movie recommendations')
  })

  it('resolves Douban timelines and group topics, dropping private or advertised rows', () => {
    const adapter = inputSources.get('豆瓣')!
    expect(adapter.resolve('192780239', 'F2')?.href).toBe('https://m.douban.com/rexxar/api/v2/status/user_timeline/192780239?start=0&count=20')
    expect(adapter.resolve('106955', 'F3')?.href).toBe('https://m.douban.com/rexxar/api/v2/group/106955/topics?start=0&count=20')
    expect(adapter.resolve('ahbei', 'F2')).toBeUndefined()
    expect(adapter.resolve('106955', 'F5')).toBeUndefined()
    const parse = adapter.parse!
    expect(parse(JSON.stringify({ items: [
      { status: { id: 9, text: '', card: { title: '转租' }, url: 'https://www.douban.com/people/192780239/status/9/', create_time: '2026-11-05 13:05:55' } },
      { status: { id: 10, text: 'Secret', url: 'https://www.douban.com/people/1/status/10/', is_private: true } },
    ] }))).toEqual([{ id: '9', title: '转租', url: 'https://www.douban.com/people/192780239/status/9/', publishedAt: '2026-11-05 13:05:55' }])
    expect(parse(JSON.stringify({ topics: [
      { id: '8', title: '讨论', create_time: '2026-11-05 13:05:53' },
      { id: '7', title: '广告', is_ad: true },
    ] }))).toEqual([{ id: '8', title: '讨论', url: 'https://www.douban.com/group/topic/8/', publishedAt: '2026-11-05 13:05:53' }])
    expect(() => parse('{}')).toThrow('Invalid Douban feed')
  })

  it('parses distinct Meetup lists and a selected group RSS', () => {
    const online = route('Meetup', 'F1')!.parse!
    const ranked = route('Meetup', 'F4')!.parse!
    const topic = route('Meetup', 'F3')!.parse!
    const events = { edges: [
      { node: { id: '317', title: 'Drinks', eventUrl: 'https://www.meetup.com/bar-buddy/events/317/', dateTime: '2026-11-07T20:00:00-05:00' } },
      { node: { id: 'x', title: 'Bad', eventUrl: 'https://example.com/events/1/' } },
    ] }
    expect(online(JSON.stringify({ data: { recommendedEvents: events } }))).toEqual([{ id: '317', title: 'Drinks', url: 'https://www.meetup.com/bar-buddy/events/317/', publishedAt: '2026-11-07T20:00:00-05:00' }])
    expect(ranked(JSON.stringify({ data: { recommendedEvents: { edges: [] } } }))).toEqual([])
    expect(topic(JSON.stringify({ data: { eventSearch: events } }))[0]?.title).toBe('Drinks')
    expect(() => online('{}')).toThrow('Invalid Meetup events')
    const groups = inputSources.get('Meetup')!
    expect(groups.resolve('bar-buddy', 'F5')?.href).toBe('https://www.meetup.com/bar-buddy/events/rss/')
    expect(groups.resolve('Bad_Name', 'F5')).toBeUndefined()
    expect(groups.resolve('bar-buddy', 'F1')).toBeUndefined()
  })

  it('keeps public Confluence pages separate from the authorized F2 watch list', () => {
    const parse = route('Confluence页面动态', 'F5')!.parse!
    expect(parse(JSON.stringify({ results: [
      { content: { id: '15' }, title: 'Page', url: '/spaces/DOC/pages/15/Page', lastModified: '2026-09-28T00:00:00Z' },
      { content: { id: '16' }, title: 'Escape', url: '//evil.example/x', timestamp: 1 },
    ] }))).toEqual([{ id: '15', title: 'Page', url: 'https://confluence.atlassian.com/spaces/DOC/pages/15/Page', publishedAt: '2026-09-28T00:00:00Z' }])
    expect(route('Confluence页面动态', 'F2')).toBeUndefined()
    expect(() => parse('{}')).toThrow('Invalid Confluence search')
  })

  it('resolves an Eventbrite organizer and drops events without a public ticket URL', () => {
    const adapter = inputSources.get('Eventbrite')!
    expect(adapter.resolve('1470947054', 'F5')?.href).toBe('https://www.eventbrite.com/api/v3/organizers/1470947054/events/?status=live&order_by=start_desc')
    expect(adapter.resolve('1', 'F5')).toBeUndefined()
    expect(adapter.resolve('1470947054', 'F1')).toBeUndefined()
    expect(adapter.parse!(JSON.stringify({ events: [
      { id: '199', name: { text: 'Talk' }, url: 'https://www.eventbrite.co.uk/e/talk-tickets-199', start: { utc: '2026-11-10T19:00:00Z' } },
      { id: '200', name: { text: 'Hidden' }, url: 'http://www.eventbrite.com/e/hidden' },
    ] }))).toEqual([{ id: '199', title: 'Talk', url: 'https://www.eventbrite.co.uk/e/talk-tickets-199', publishedAt: '2026-11-10T19:00:00Z' }])
    expect(() => adapter.parse!('{}')).toThrow('Invalid Eventbrite organizer events')
  })

  it('reads only actions from the selected Trello board in F2 and F5', async () => {
    const adapter = inputSources.get('Trello看板动态')!
    const cards = adapter.resolve('nC8QJJoZ', 'F3')!
    const actions = adapter.resolve('nC8QJJoZ', 'F2')!
    expect(cards.href).toBe('https://trello.com/1/boards/nC8QJJoZ/cards?fields=id,name,url,dateLastActivity&limit=20')
    expect(actions.href).toBe('https://trello.com/1/boards/nC8QJJoZ/actions?filter=createCard,commentCard,updateCard&limit=20')
    expect(adapter.resolve('nC8QJJoZ', 'F5')?.href).toBe(actions.href)
    expect(adapter.resolve('trello', 'F2')).toBeUndefined()
    expect(adapter.resolve('me', 'F2')).toBeUndefined()
    expect(adapter.resolve('short', 'F3')).toBeUndefined()
    const id = '61e6f4ace2967858fa4f743b'
    expect(await adapter.readFixed!(cards, async () => Response.json([
      { id, name: 'Card', url: 'https://trello.com/c/iufLokBz/1716-card', dateLastActivity: '2026-08-12T21:40:24.630Z' },
      { id, name: 'Offsite', url: 'https://example.com/c/iufLokBz' },
    ]))).toEqual([
      { id, title: 'Card', url: 'https://trello.com/c/iufLokBz/1716-card', publishedAt: '2026-08-12T21:40:24.630Z' },
    ])
    const publishedAt = '2026-08-12T21:40:24.630Z'
    const card = { name: 'Moved', shortLink: 'iufLokBz' }
    expect(await adapter.readFixed!(actions, async () => Response.json([
      { id, type: 'commentCard', date: publishedAt, data: { card, board: { shortLink: 'nC8QJJoZ' }, text: 'An update' } },
      { id, type: 'updateCard', date: publishedAt, data: { card, board: { shortLink: 'other123' } } },
      { id, name: 'Roster entry', url: 'https://trello.com/b/nC8QJJoZ' },
    ]))).toEqual([{ id, title: 'Moved', url: 'https://trello.com/c/iufLokBz', publishedAt, summary: 'Card comment',
      content: { text: 'An update', format: 'text' } }])
    await expect(adapter.readFixed!(actions, async () => Response.json({}))).rejects.toThrow('Invalid Trello feed')
  })

  it('resolves Yuque books and documents', () => {
    const adapter = inputSources.get('语雀知识库更新')!
    expect(adapter.resolve('84140', 'F2')?.href).toBe('https://www.yuque.com/api/groups/84140/books?limit=20&offset=0')
    expect(adapter.resolve('24863389', 'F5')?.href).toBe('https://www.yuque.com/api/docs?book_id=24863389&limit=20')
    expect(adapter.resolve('1', 'F5')).toBeUndefined()
    expect(adapter.resolve('84140', 'F6')).toBeUndefined()
    expect(adapter.parse!(JSON.stringify({ data: [
      { id: 67249790, title: '指南', slug: 'vbtstk', updated_at: '2026-06-17T08:00:26.000Z' },
      { id: 1840156, name: '空间', slug: 'organizations', user: { login: 'yuque' }, updated_at: '2026-09-29T07:30:24.000Z' },
      { id: 3, slug: 'missing-title' },
    ] }))).toEqual([
      { id: '67249790', title: '指南', url: 'https://www.yuque.com/go/doc/67249790', publishedAt: '2026-06-17T08:00:26.000Z' },
      { id: '1840156', title: '空间', url: 'https://www.yuque.com/yuque/organizations', publishedAt: '2026-09-29T07:30:24.000Z' },
    ])
    expect(() => adapter.parse!('{}')).toThrow('Invalid Yuque feed')
  })
})
