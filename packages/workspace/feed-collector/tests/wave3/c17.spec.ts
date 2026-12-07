import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c17.ts'

function anonymousHome(body = '<html>雪球</html>'): Response {
  return new Response(body, { headers: [['set-cookie', 'xq_a_token=abcdef0123456789abcd; Path=/']] })
}

const popular = publicRoutes.find(route => route.sourceName === 'Patreon')!
const keylol = inputSources.get('SteamCN社区')!
const yiche = inputSources.get('易车')!
const xueqiu = inputSources.get('雪球')!

function keylolRow(id: string, title: string, day?: string): string {
  const published = day ? `<em><span title="${day}">1&nbsp;小时前</span> 发表</em>` : ''
  return `id="normalthread_${id}"><a class="s xst">${title}</a>${published}`
}

describe('wave 3 group c17', () => {
  it('publishes the verified forum and the popular-this-week ranking', () => {
    expect(publicRoutes.map(route => [route.sourceName, route.flow])).toEqual([
      ['Patreon', 'F4'],
    ])
    expect(publicRoutes.every(route => route.url.startsWith('https://') && !route.url.includes('rsshub.app') && route.userAgent === DEFAULT_USER_AGENT)).toBe(true)
    expect(popular.url).toBe('https://www.patreon.com/api/explore/sections?include=items.campaign&json-api-version=1.0&fields%5Bexplore-campaign%5D=name%2Cvanity%2Curl%2Ccreation_name')
    expect([...inputSources.keys()]).toEqual(['SteamCN社区', '易车', '雪球'])
    expect(keylol.resolve('275', 'F3')?.href).toBe('https://keylol.com/forum.php?mod=forumdisplay&fid=275')
    expect(keylol.resolve('0', 'F3')).toBeUndefined()
    expect(keylol.resolve('275', 'F4')).toBeUndefined()
    expect(yiche.resolve('28093752', 'F5')?.href).toBe('https://i.yiche.com/u28093752/!all/')
    expect(yiche.resolve('u28093752', 'F5')).toBeUndefined()
    expect(xueqiu.resolve('2705899565', 'F5')?.href).toBe('https://www.xueqiu.com/v4/statuses/user_timeline.json?user_id=2705899565&type=0&count=20&page=1')
    expect(xueqiu.resolve('2705899565', 'F1')).toBeUndefined()
    expect(xueqiu.maxRequests).toBe(2)
  })

  it('parses one Keylol board and rejects a login wall', () => {
    expect(keylol.parse!(`${keylolRow('1054662', '悲报 &amp; XBOX', '2026-11-5')}${keylolRow('1054575', ' 时之笛 ', '2026-02-31')}${keylolRow('1054575', '重复')}${keylolRow('3', ' ')}`)).toEqual([
      { id: '1054662', title: '悲报 & XBOX', url: 'https://keylol.com/t1054662-1-1', publishedAt: '2026-11-05' },
      { id: '1054575', title: '时之笛', url: 'https://keylol.com/t1054575-1-1' },
    ])
    expect(() => keylol.parse!('您需要先登录才能继续本操作')).toThrow('Keylol login is required')
    expect(() => keylol.parse!('<html>提示信息</html>')).toThrow('Invalid Keylol forum')
  })

  it('parses Yiche videos and articles and rejects an empty author page', () => {
    const body = [
      '<div class="video-item point-content"><h2 class="title"><a href="//vc.yiche.com/vplay/14071353.html">挑战魔幻重庆</a></h2><span>2026-11-05</span></div>',
      '<div class="article-item point-content"><h2 class="title"><a href="https://hao.yiche.com/wenzhang/114317501/">MONA L05</a></h2><span>2026-11-01</span></div>',
      '<div class="article-item point-content"><h2 class="title"><a href="https://news.yiche.com/hao/wenzhang/9/">新闻稿</a></h2></div>',
      '<div class="article-item point-content"><h2 class="title"><a href="https://example.com/wenzhang/1/">外站</a></h2></div>',
      '<div class="video-item point-content"><h2 class="title"><a href="//vc.yiche.com/vplay/1.html"> </a></h2></div>',
    ].join('')
    expect(yiche.parse!(body)).toEqual([
      { id: 'video-14071353', title: '挑战魔幻重庆', url: 'https://vc.yiche.com/vplay/14071353.html', summary: '视频', publishedAt: '2026-11-05' },
      { id: 'article-114317501', title: 'MONA L05', url: 'https://hao.yiche.com/wenzhang/114317501/', summary: '文章', publishedAt: '2026-11-01' },
      { id: 'article-9', title: '新闻稿', url: 'https://news.yiche.com/hao/wenzhang/9/', summary: '文章' },
    ])
    expect(() => yiche.parse!('<html></html>')).toThrow('Invalid Yiche author')
  })

  it('keeps Patreon popular-this-week order and drops other sections', () => {
    const body = JSON.stringify({
      data: [
        { id: 'explore-section-new-campaigns', relationships: { items: { data: [{ relationships: { campaign: { data: { id: '1' } } } }] } } },
        {
          id: 'explore-section-trending-campaigns-tile-campaign-carousel-all-Popular this week',
          relationships: { items: { data: [
            { relationships: { campaign: { data: { id: '14952254' } } } },
            { id: 'section-item-campaign-8' },
            { relationships: { campaign: { data: { id: '2' } } } },
            { relationships: { campaign: { data: { id: '3' } } } },
          ] } },
        },
      ],
      included: [
        { id: '2', type: 'explore-campaign', attributes: { name: ' ', url: 'https://www.patreon.com/Blank' } },
        { id: '14952254', type: 'explore-campaign', attributes: { name: ' Culture Study ', url: 'https://www.patreon.com/CultureStudy?utm=1' } },
        { id: '8', type: 'explore-campaign', attributes: { name: 'Bassy', url: 'https://www.patreon.com/BassyGames' } },
        { id: '3', type: 'explore-campaign', attributes: { name: 'Elsewhere', url: 'https://example.com/Elsewhere' } },
        { id: '1', type: 'explore-campaign', attributes: { name: 'Not this week', url: 'https://www.patreon.com/Other' } },
      ],
    })
    expect(popular.parse!(body)).toEqual([
      { id: '14952254', title: 'Culture Study', url: 'https://www.patreon.com/CultureStudy' },
      { id: '8', title: 'Bassy', url: 'https://www.patreon.com/BassyGames' },
    ])
    expect(() => popular.parse!('[]')).toThrow('Invalid Patreon popular creators')
    expect(() => popular.parse!('{"data":[],"included":[]}')).toThrow('Invalid Patreon popular creators')
  })

  it('reads a Xueqiu author after the anonymous homepage token', async () => {
    const url = xueqiu.resolve('2705899565', 'F5')!
    const publishedAt = new Date(1_793_881_428_000).toISOString()
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      if (requestUrl(input) === 'https://www.xueqiu.com/') {
        return anonymousHome()
      }
      return Response.json({ statuses: [
        { id: 415718511, user_id: 2705899565, title: '', description: '<a href="https://xueqiu.com/S/SZ300308">$中际旭创(SZ300308)$</a> 正文', created_at: 1_793_881_428_000, retweet_status_id: 0 },
        { id: 8, user_id: 1, description: '别人的帖子', created_at: 1_793_881_428_000 },
        { id: 9, user_id: 2705899565, description: '转发一句', created_at: 1_793_881_428_000, retweet_status_id: 44, retweeted_status: { description: '原文' } },
      ] })
    })
    expect(await xueqiu.readFixed!(url, fetch)).toEqual([
      { id: '415718511', title: '$中际旭创(SZ300308)$ 正文', url: 'https://www.xueqiu.com/2705899565/415718511', publishedAt },
      { id: '9', title: '转发一句', url: 'https://www.xueqiu.com/2705899565/9', publishedAt, summary: '转发 44' },
    ])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('skips Keylol and Yiche entries without a title and falls back to the retweeted text on Xueqiu', async () => {
    const untitled = 'id="normalthread_7"><span>no title link</span>'
    expect(keylol.parse!(`${untitled}${keylolRow('8', '有标题')}`)).toEqual([
      { id: '8', title: '有标题', url: 'https://keylol.com/t8-1-1' },
    ])
    expect(yiche.parse!('<div class="article-item point-content"></div><div class="article-item point-content"><h2 class="title"><a href="https://news.yiche.com/hao/wenzhang/9/">新闻稿</a></h2></div>'))
      .toEqual([{ id: 'article-9', title: '新闻稿', url: 'https://news.yiche.com/hao/wenzhang/9/', summary: '文章' }])
    const publishedAt = new Date(1_793_881_428_000).toISOString()
    const row = (id: number, extra: Record<string, unknown>): Record<string, unknown> =>
      ({ id, user_id: 2705899565, created_at: 1_793_881_428_000, ...extra })
    const fetch = vi.fn<typeof globalThis.fetch>(async input => requestUrl(input) === 'https://www.xueqiu.com/'
      ? anonymousHome()
      : Response.json({ statuses: [
        row(1, { retweeted_status: { title: '转发标题' } }),
        row(2, { retweeted_status: { description: '转发描述' } }),
        row(3, { retweeted_status: {} }),
        row(4, {}),
      ] }))
    expect(await xueqiu.readFixed!(xueqiu.resolve('2705899565', 'F5')!, fetch)).toEqual([
      { id: '1', title: '转发标题', url: 'https://www.xueqiu.com/2705899565/1', publishedAt },
      { id: '2', title: '转发描述', url: 'https://www.xueqiu.com/2705899565/2', publishedAt },
    ])
  })

  it('stops Xueqiu, Keylol, and Yiche reads that are not the expected document', async () => {
    const user = xueqiu.resolve('2705899565', 'F5')!
    const waf = vi.fn<typeof globalThis.fetch>(async () => anonymousHome('<html aliyun_waf></html>'))
    await expect(xueqiu.readFixed!(user, waf)).rejects.toThrow('Xueqiu session is required')
    const denied = vi.fn<typeof globalThis.fetch>(async input => requestUrl(input) === 'https://www.xueqiu.com/'
      ? anonymousHome()
      : new Response('{"error_code":"400016"}', { status: 400 }))
    await expect(xueqiu.readFixed!(user, denied)).rejects.toThrow('Xueqiu returned HTTP 400')
    const coded = vi.fn<typeof globalThis.fetch>(async input => requestUrl(input) === 'https://www.xueqiu.com/'
      ? anonymousHome()
      : Response.json({ error_code: 400016 }))
    await expect(xueqiu.readFixed!(user, coded)).rejects.toThrow('Xueqiu returned 400016')
    const html = vi.fn<typeof globalThis.fetch>(async input => requestUrl(input) === 'https://www.xueqiu.com/'
      ? anonymousHome()
      : new Response('<textarea id="renderData">'))
    await expect(xueqiu.readFixed!(user, html)).rejects.toThrow('Xueqiu session is required')
    await expect(xueqiu.readFixed!(new URL('https://www.xueqiu.com/v4/statuses/user_timeline.json'), vi.fn<typeof globalThis.fetch>())).rejects.toThrow('Invalid Xueqiu user')
    await expect(keylol.readFixed!(keylol.resolve('1', 'F3')!, async () => new Response('', { status: 503 }))).rejects.toThrow('Keylol returned HTTP 503')
    await expect(yiche.readFixed!(yiche.resolve('1', 'F5')!, async () => new Response('', { status: 404 }))).rejects.toThrow('Yiche returned HTTP 404')
  })
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
