import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c19.ts'

const anyFunction: unknown = expect.any(Function)

const weekly = publicRoutes.find(item => item.sourceName === '小众软件社区' && item.flow === 'F4')!
const author = inputSources.get('小众软件社区')!
const organizer = inputSources.get('活动行')!
const creator = inputSources.get('Gumroad')!
const publishedAt = '2026-11-02T12:38:38.745Z'

function topic(id: number, extra: Record<string, unknown> = {}) {
  return { id, title: ` 标题${id} `, slug: 'topic', created_at: publishedAt, ...extra }
}

function action(id: number, extra: Record<string, unknown> = {}) {
  return {
    action_type: 4, post_number: 1, topic_id: id, title: ` 帖子${id} `, slug: 'topic',
    acting_username: 'Qingwa', created_at: publishedAt, ...extra,
  }
}

function event(id: number, extra: Record<string, unknown> = {}) {
  return { Id: id, Title: ` 活动${id} `, IsPrivate: false, Organizers: [1, 531423154404], UpdateDate: '/Date(1793808718000)/', ...extra }
}

function page(document: unknown): string {
  const encoded = JSON.stringify(document)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  return `<div id="app" data-page="${encoded}"></div>`
}

function profile(sections: unknown, extra: Record<string, unknown> = {}) {
  return {
    component: 'Users/Show',
    props: {
      creator_profile: { subdomain: 'paycheckportfolio.gumroad.com' },
      sections,
      ...extra,
    },
  }
}

function product(permalink: string, extra: Record<string, unknown> = {}) {
  return {
    permalink, name: ' A & B ', url: `https://paycheckportfolio.gumroad.com/l/${permalink}?layout=profile`, ...extra,
  }
}

describe('c19 public feeds', () => {
  it('publishes the weekly ranking and author, organizer, and creator selectors', () => {
    expect(publicRoutes.map(item => `${item.sourceName}/${item.flow}`)).toEqual(['小众软件社区/F4'])
    expect(weekly.url).toBe('https://meta.appinn.net/top.json?period=weekly')
    expect(weekly.userAgent).toBe(DEFAULT_USER_AGENT)
    expect(weekly.url).not.toContain('rsshub.app')
    expect([...inputSources.keys()]).toEqual(['小众软件社区', '活动行', 'Gumroad'])
    expect(author).toMatchObject({ input: 'account', flows: ['F5'], fixedOrigin: 'https://meta.appinn.net' })
    expect(organizer).toMatchObject({ input: 'account', flows: ['F5'], fixedOrigin: 'https://www.huodongxing.com' })
    expect(creator).toMatchObject({ input: 'account', flows: ['F5'], read: anyFunction })
    expect(creator.readFixed).toBeUndefined()
  })

  it('keeps the Discourse weekly order and drops rows that are not ranked topics', () => {
    const parse = weekly.parse!
    const ranked = Array.from({ length: 31 }, (_, index) => topic(index + 1))
    ranked.splice(1, 0, topic(1))
    expect(parse(JSON.stringify({ topic_list: { for_period: 'weekly', topics: [
      topic(95058),
      { pinned: true, ...topic(2) },
      { pinned: false, pinned_globally: true, ...topic(3) },
      { id: '95059', title: '字符串', slug: 'topic' },
      { id: 1.5, title: '小数', slug: 'topic' },
      { id: 0, title: '零', slug: 'topic' },
      { id: 4, title: ' ', slug: 'topic' },
      { id: 5, title: 5, slug: 'topic' },
      { id: 6, title: '无标识', slug: ' ' },
      { id: 7, title: '坏标识', slug: 'bad slug' },
      { id: 8, title: '无时间', slug: 'topic' },
      { id: 9, title: '坏时间', slug: 'topic', created_at: 'yesterday' },
      { id: 10, title: '非法日期', slug: 'topic', created_at: '2026-13-40T00:00:00.000Z' },
      'row',
      null,
    ] } }))).toEqual([
      { id: '95058', title: '标题95058', url: 'https://meta.appinn.net/t/topic/95058', publishedAt },
      { id: '8', title: '无时间', url: 'https://meta.appinn.net/t/topic/8' },
      { id: '9', title: '坏时间', url: 'https://meta.appinn.net/t/topic/9' },
      { id: '10', title: '非法日期', url: 'https://meta.appinn.net/t/topic/10' },
    ])
    expect(parse(JSON.stringify({ topic_list: { for_period: 'weekly', topics: ranked } }))).toHaveLength(30)
    expect(parse(JSON.stringify({ topic_list: { for_period: 'weekly', topics: ranked } }))[29]?.id).toBe('30')
    expect(() => parse('{"topic_list":{"for_period":"daily","topics":[{"id":1,"title":"日榜","slug":"topic"}]}}')).toThrow('Invalid Appinn weekly top')
    expect(() => parse('{"topic_list":{"for_period":"weekly","topics":{}}}')).toThrow('Invalid Appinn weekly top')
    expect(() => parse('{"topic_list":[]}')).toThrow('Invalid Appinn weekly top')
    expect(() => parse('{}')).toThrow('Invalid Appinn weekly top')
    expect(() => parse('null')).toThrow('Invalid Appinn weekly top')
    expect(() => parse('{"topic_list":{"for_period":"weekly","topics":[]}}')).toThrow('Invalid Appinn weekly top')
    expect(() => parse('{"topic_list":{"for_period":"weekly","topics":[{"pinned":true,"id":1,"title":"置顶","slug":"topic"}]}}')).toThrow('Invalid Appinn weekly top')
    expect(() => parse('not-json')).toThrow('Invalid Appinn weekly top')
  })

  it('reads topics created by the named Discourse account', async () => {
    expect(author.resolve('Qingwa', 'F5')?.href).toBe('https://meta.appinn.net/user_actions.json?username=Qingwa&filter=4&offset=0')
    expect(author.resolve('Lahai-Roi', 'F4')).toBeUndefined()
    expect(author.resolve('../Qingwa', 'F5')).toBeUndefined()
    const url = author.resolve('Qingwa', 'F5')!
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ user_actions: [
      action(95265),
      action(2, { acting_username: 'qingwa', created_at: 'yesterday' }),
      action(3, { acting_username: 'Other' }),
      action(4, { action_type: 5 }),
      action(5, { post_number: 2 }),
      action(6, { topic_id: 'nope' }),
      action(7, { title: ' ' }),
      action(8, { slug: 'bad slug' }),
      action(9, { acting_username: ' ' }),
      'row',
    ] }))
    expect(await author.readFixed!(url, fetch)).toEqual([
      { id: '95265', title: '帖子95265', url: 'https://meta.appinn.net/t/topic/95265', publishedAt },
      { id: '2', title: '帖子2', url: 'https://meta.appinn.net/t/topic/2' },
    ])
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
    fetch.mockResolvedValueOnce(Response.json({ user_actions: [] }))
    expect(await author.readFixed!(url, fetch)).toEqual([])
    fetch.mockResolvedValueOnce(Response.json({ user_actions: [{ action_type: 5, post_number: 1, topic_id: 1, title: '回复', acting_username: 'Qingwa', slug: 'topic' }] }))
    await expect(author.readFixed!(url, fetch)).rejects.toThrow('Invalid Appinn topics')
    fetch.mockResolvedValueOnce(Response.json({ user_actions: {} }))
    await expect(author.readFixed!(url, fetch)).rejects.toThrow('Invalid Appinn topics')
    fetch.mockResolvedValueOnce(Response.json(null))
    await expect(author.readFixed!(url, fetch)).rejects.toThrow('Invalid Appinn topics')
    fetch.mockResolvedValueOnce(new Response('no', { status: 404 }))
    await expect(author.readFixed!(url, fetch)).rejects.toThrow('Appinn returned HTTP 404')
    const blocked = vi.fn<typeof globalThis.fetch>()
    await expect(author.readFixed!(new URL('https://meta.appinn.net/user_actions.json?filter=4'), blocked)).rejects.toThrow('Invalid Appinn author')
    await expect(author.readFixed!(new URL('https://meta.appinn.net/user_actions.json?username=../x&filter=4'), blocked)).rejects.toThrow('Invalid Appinn author')
    await expect(author.readFixed!(new URL('https://meta.appinn.net/user_actions.json?username=Qingwa&filter=5'), blocked)).rejects.toThrow('Invalid Appinn author')
    await expect(author.readFixed!(new URL('https://meta.appinn.net/user_actions.json?username=Qingwa'), blocked)).rejects.toThrow('Invalid Appinn author')
    await expect(author.readFixed!(new URL('https://meta.appinn.net/latest.json?username=Qingwa&filter=4'), blocked)).rejects.toThrow('Invalid Appinn author')
    expect(blocked).not.toHaveBeenCalled()
  })

  it('reads one organizer event list from the public form', async () => {
    expect(organizer.resolve('531423154404', 'F5')?.href).toBe('https://www.huodongxing.com/org/moreevents?oid=531423154404')
    expect(organizer.resolve('https://www.huodongxing.com/org/531423154404', 'F5')).toEqual(organizer.resolve('531423154404', 'F5'))
    expect(organizer.resolve('https://other.example/org/531423154404', 'F5')).toBeUndefined()
    expect(organizer.resolve('12345', 'F5')).toBeUndefined()
    expect(organizer.resolve('0123456', 'F5')).toBeUndefined()
    expect(organizer.resolve('531423154404', 'F2')).toBeUndefined()
    const url = organizer.resolve('531423154404', 'F5')!
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json([
      event(7885123323400),
      event(7885123323401, { UpdateDate: 1, CreateDate: '/Date(1793349209000+0800)/' }),
      event(7885123323402, { UpdateDate: 'tomorrow', CreateDate: '/Date(9999999999999999999)/' }),
      event(1874002432300, { Organizers: [5557312100570], Title: '其他主办方' }),
      event(3, { Organizers: [] }),
      event(4, { Organizers: '531423154404' }),
      event(5, { IsPrivate: true }),
      event(6, { Title: ' ' }),
      event(7, { Id: 0 }),
      'row',
    ])).mockResolvedValueOnce(Response.json([]))
    expect(await organizer.readFixed!(url, fetch)).toEqual([
      { id: '7885123323400', title: '活动7885123323400', url: 'https://www.huodongxing.com/event/7885123323400', publishedAt: '2026-11-04T16:11:58.000Z' },
      { id: '7885123323401', title: '活动7885123323401', url: 'https://www.huodongxing.com/event/7885123323401', publishedAt: '2026-10-30T08:33:29.000Z' },
      { id: '7885123323402', title: '活动7885123323402', url: 'https://www.huodongxing.com/event/7885123323402' },
    ])
    expect(new Request(fetch.mock.calls[0]![0]).url).toBe('https://www.huodongxing.com/org/moreevents')
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://www.huodongxing.com',
        referer: 'https://www.huodongxing.com/org/531423154404',
        'user-agent': DEFAULT_USER_AGENT,
      },
      body: 'oid=531423154404&type=5&pi=1&ps=10&contentType=json',
    })
    fetch.mockResolvedValueOnce(Response.json([]))
    expect(await organizer.readFixed!(url, fetch)).toEqual([])
    fetch.mockResolvedValueOnce(Response.json([{ Id: 1, Title: '别人的', Organizers: [9] }]))
    await expect(organizer.readFixed!(url, fetch)).rejects.toThrow('Invalid Huodongxing events')
    fetch.mockResolvedValueOnce(Response.json({ error: 1 }))
    await expect(organizer.readFixed!(url, fetch)).rejects.toThrow('Invalid Huodongxing events')
    fetch.mockResolvedValueOnce(new Response('no', { status: 403 }))
    await expect(organizer.readFixed!(url, fetch)).rejects.toThrow('Huodongxing returned HTTP 403')
    const blocked = vi.fn<typeof globalThis.fetch>()
    await expect(organizer.readFixed!(new URL('https://www.huodongxing.com/org/moreevents?oid=12'), blocked)).rejects.toThrow('Invalid Huodongxing organizer')
    await expect(organizer.readFixed!(new URL('https://www.huodongxing.com/org/moreevents'), blocked)).rejects.toThrow('Invalid Huodongxing organizer')
    await expect(organizer.readFixed!(new URL('https://www.huodongxing.com/org/other?oid=531423154404'), blocked)).rejects.toThrow('Invalid Huodongxing organizer')
    expect(blocked).not.toHaveBeenCalled()
  })

  it('reads another organizer page and keeps one copy of overlapping events', async () => {
    const url = organizer.resolve('531423154404', 'F5')!
    const first = Array.from({ length: 10 }, (_, index) => event(7885123323400 + index))
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json([first[9], event(7885123323410)]))
    expect((await organizer.readFixed!(url, fetch)).map(value => Number(value.id))).toEqual(
      Array.from({ length: 11 }, (_, index) => 7885123323400 + index),
    )
    expect(fetch.mock.calls[1]?.[1]?.body).toBe('oid=531423154404&type=5&pi=2&ps=10&contentType=json')
  })

  it('reads public products from a creator profile page', async () => {
    expect(creator.resolve('paycheckportfolio', 'F5')?.href).toBe('https://paycheckportfolio.gumroad.com/')
    expect(creator.resolve('ab', 'F5')?.href).toBe('https://ab.gumroad.com/')
    expect(creator.resolve('Paycheck', 'F5')).toBeUndefined()
    expect(creator.resolve('-ab', 'F5')).toBeUndefined()
    expect(creator.resolve('ab-', 'F5')).toBeUndefined()
    expect(creator.resolve('paycheckportfolio', 'F4')).toBeUndefined()
    const url = creator.resolve('paycheckportfolio', 'F5')!
    const html = page(profile([
      'skip',
      { type: 'Other' },
      {
        type: 'SellerProfileProductsSection',
        search_results: { products: [
          product('stfkj'),
          product('stfkj'),
          { permalink: 'NO', name: '大写', url: 'https://paycheckportfolio.gumroad.com/l/NO' },
          { permalink: 'blank', name: ' ', url: 'https://paycheckportfolio.gumroad.com/l/blank' },
          { permalink: 'missing', name: '缺链接' },
          { permalink: 'bad', name: '坏链接', url: 'not a url' },
          { permalink: 'http', name: '明文', url: 'http://paycheckportfolio.gumroad.com/l/http' },
          { permalink: 'evil', name: '外站', url: 'https://evil.gumroad.com/l/evil' },
          { permalink: 'path', name: '错路径', url: 'https://paycheckportfolio.gumroad.com/l/other' },
          'row',
        ] },
      },
    ]))
    const get = vi.fn(async () => html)
    expect(await creator.read!(url, get)).toEqual([
      { id: 'stfkj', title: 'A & B', url: 'https://paycheckportfolio.gumroad.com/l/stfkj' },
    ])
    expect(get).toHaveBeenCalledWith(url)
    const empty = vi.fn(async () => page(profile([{ type: 'SellerProfileProductsSection', search_results: { products: [] } }])))
    expect(await creator.read!(url, empty)).toEqual([])
    await expect(creator.read!(url, async () => page(profile([{ type: 'SellerProfileProductsSection', search_results: { products: [{ permalink: 'nope', name: 'Nope', url: 'https://evil.test/l/nope' }] } }])))).rejects.toThrow('Invalid Gumroad products')
    await expect(creator.read!(url, async () => page(profile([{ type: 'SellerProfileProductsSection' }])))).rejects.toThrow('Invalid Gumroad products')
    await expect(creator.read!(url, async () => page(profile([{ type: 'SellerProfileProductsSection', search_results: {} }])))).rejects.toThrow('Invalid Gumroad products')
    await expect(creator.read!(url, async () => page(profile([{ type: 'Other' }])))).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => page(profile({})))).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => page({ component: 'Users/Show', props: { creator_profile: { subdomain: 'other.gumroad.com' }, sections: [] } }))).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => page({ component: 'Users/Show', props: { sections: [] } }))).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => page({ component: 'Users/Show' }))).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => page({ component: 'Discover/Index', props: {} }))).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => page(null))).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => '<div id="app" data-page="{"></div>')).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => '<div id="app" data-page=""></div>')).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(url, async () => '<html></html>')).rejects.toThrow('Invalid Gumroad creator')
    const blocked = vi.fn(async () => '')
    await expect(creator.read!(new URL('https://evil.example/'), blocked)).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(new URL('https://ab.gumroad.com/l/x'), blocked)).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(new URL('https://ab.gumroad.com/?q=1'), blocked)).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(new URL('https://u:x@ab.gumroad.com/'), blocked)).rejects.toThrow('Invalid Gumroad creator')
    await expect(creator.read!(new URL('https://:x@ab.gumroad.com/'), blocked)).rejects.toThrow('Invalid Gumroad creator')
    expect(blocked).not.toHaveBeenCalled()
  })

  it('reads public creator posts from the selected Gumroad profile section', async () => {
    const url = creator.resolve('studio/posts', 'F5')!
    const post = { id: 'public-post-id==', name: 'A public update', slug: 'a-public-update', published_at: '2026-11-04T10:00:00Z' }
    const profile = (posts: readonly object[]) => ({ component: 'Users/Show', props: {
      creator_profile: { subdomain: 'studio.gumroad.com' },
      sections: [
        { type: 'SellerProfileProductsSection', search_results: { products: [
          { permalink: 'LHplv', id: 'product-id==', name: 'Course', url: 'https://studio.gumroad.com/l/course?layout=profile' },
        ] } },
        { type: 'SellerProfilePostsSection', posts },
      ],
    } })
    const html = (posts: readonly object[]) => `<div id="app" data-page="${JSON.stringify(profile(posts)).replaceAll('"', '&quot;')}"></div>`
    const get = vi.fn(async () => html([post, post]))
    const item = { id: 'post:public-post-id==', title: 'A public update',
      url: 'https://studio.gumroad.com/p/a-public-update', publishedAt: '2026-11-04T10:00:00.000Z' }
    expect(url.href).toBe('https://studio.gumroad.com/posts')
    expect(creator.resolve('studio/posts/other', 'F5')).toBeUndefined()
    expect(await creator.read!(url, get)).toEqual([item])
    expect(get).toHaveBeenCalledWith(new URL('https://studio.gumroad.com/'))
    expect(await creator.read!(creator.resolve('studio', 'F5')!, get)).toEqual([
      { id: 'LHplv', title: 'Course', url: 'https://studio.gumroad.com/l/course' }, item,
    ])
    await expect(creator.read!(url, async () => html([]))).resolves.toEqual([])
    await expect(creator.read!(url, async () => html([{ ...post, slug: '../checkout' }]))).rejects.toThrow('Invalid Gumroad profile post')
  })
})
