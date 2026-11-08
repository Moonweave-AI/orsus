import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b11.ts'

const home = publicRoutes.find(route => route.sourceName === '淘宝')!
const discovery = publicRoutes.find(route => route.sourceName === 'Pixiv' && route.flow === 'F1')!
const ranking = publicRoutes.find(route => route.sourceName === 'Pixiv' && route.flow === 'F4')!
const amazon = publicRoutes.find(route => route.sourceName === 'Amazon' && route.flow === 'F4')!
const jobs = publicRoutes.find(route => route.sourceName === 'LinkedIn Jobs' && route.flow === 'F1')!
const pixiv = inputSources.get('Pixiv')!

describe('wave 2 group b11', () => {
  it('publishes the fixed documents and the Pixiv member selector', () => {
    expect(publicRoutes.map(route => [route.sourceName, route.flow])).toEqual([
      ['淘宝', 'F1'],
      ['Product Hunt商店发现', 'F1'],
      ['Product Hunt商店发现', 'F5'],
      ['Pixiv', 'F1'],
      ['Pixiv', 'F4'],
      ['Amazon', 'F4'],
      ['Amazon', 'F5'],
      ['LinkedIn Jobs', 'F1'],
      ['LinkedIn Jobs', 'F5'],
    ])
    expect(publicRoutes.every(route => route.url.startsWith('https://') && !route.url.includes('rsshub.app'))).toBe(true)
    expect(inputSources.size).toBe(1)
    expect(pixiv.resolve('11', 'F5')?.href).toBe('https://www.pixiv.net/ajax/user/11/profile/top?lang=en')
    expect(pixiv.resolve('0', 'F5')).toBeUndefined()
    expect(pixiv.resolve('11', 'F1')).toBeUndefined()
  })

  it('parses Taobao homepage cards and drops a short id', () => {
    const body = '{"shortTitle":" 农夫山泉 ","benefit":"全网低价","itemId":"730344766230"}{"shortTitle":"","itemId":"666640816810"}{"shortTitle":"短","itemId":"123"}'
    expect(home.parse!(body)).toEqual([{ id: '730344766230', title: '农夫山泉', url: 'https://item.taobao.com/item.htm?id=730344766230' }])
    expect(() => home.parse!('<html></html>')).toThrow('Invalid Taobao homepage')
  })

  it('parses Pixiv discovery and ranking and drops a blank title', () => {
    expect(discovery.parse!(JSON.stringify({ error: false, body: { illusts: [
      { id: '151650606', title: ' 猫 ' },
      { id: 'bad', title: '跳过' },
      { id: '2', title: ' ' },
    ] } }))).toEqual([{ id: '151650606', title: '猫', url: 'https://www.pixiv.net/artworks/151650606' }])
    const publishedAt = new Date(1_793_636_759_000).toISOString()
    expect(ranking.parse!(JSON.stringify({ contents: [
      { illust_id: 151616953, title: ' 日榜 ', illust_upload_timestamp: 1_793_636_759 },
      { illust_id: 3, title: '' },
    ] }))).toEqual([{ id: '151616953', title: '日榜', url: 'https://www.pixiv.net/artworks/151616953', publishedAt }])
    expect(() => discovery.parse!('{"error":true}')).toThrow('Invalid Pixiv discovery')
    expect(() => discovery.parse!('nope')).toThrow('Invalid Pixiv discovery')
    expect(() => ranking.parse!('{}')).toThrow('Invalid Pixiv ranking')
  })

  it('reads one Pixiv member and rejects a bad profile document', async () => {
    const url = new URL('https://www.pixiv.net/ajax/user/11/profile/top?lang=en')
    const body = JSON.stringify({ error: false, body: { illusts: {
      11: { id: '11', title: ' 红叶 ', createDate: '2026-11-02T12:00:32+09:00' },
      bad: { id: 'x', title: '跳过' },
    } } })
    expect(await pixiv.readFixed!(url, async () => new Response(body, { status: 200 }))).toEqual([
      { id: '11', title: '红叶', url: 'https://www.pixiv.net/artworks/11', publishedAt: '2026-11-02T12:00:32+09:00' },
    ])
    expect(() => pixiv.parse!('{"error":false,"body":{"illusts":[]}}')).toThrow('Invalid Pixiv works')
    await expect(pixiv.readFixed!(url, async () => new Response('', { status: 403 }))).rejects.toThrow('Pixiv returned HTTP 403')
    await expect(pixiv.readFixed!(new URL('https://www.pixiv.net/ajax/user/abc/profile/top'), async () => new Response('{}', { status: 200 }))).rejects.toThrow('Invalid Pixiv user')
  })

  it('parses Amazon rankings and LinkedIn job cards', () => {
    const grid = 'data-asin="B0HJB69GJL"><img alt="AirPods &quot;5&quot;">data-asin="" data-asin="B0GVTPKJVT"><div></div>'
    expect(amazon.parse!(grid)).toEqual([{ id: 'B0HJB69GJL', title: 'AirPods "5"', url: 'https://www.amazon.com/dp/B0HJB69GJL' }])
    expect(() => amazon.parse!('<html></html>')).toThrow('Invalid Amazon ranking')
    const card = '<li data-entity-urn="urn:li:jobPosting:4485087070"><a href="https://www.linkedin.com/jobs/view/estimator-4485087070?refId=a&amp;pageNum=0"><h3 class="base-search-card__title"> Estimator </h3></li><li data-entity-urn="urn:li:jobPosting:2"><h3 class="base-search-card__title"> </h3></li>'
    expect(jobs.parse!(card)).toEqual([{ id: '4485087070', title: 'Estimator', url: 'https://www.linkedin.com/jobs/view/estimator-4485087070?refId=a&pageNum=0' }])
    expect(() => jobs.parse!('<html></html>')).toThrow('Invalid LinkedIn jobs')
  })
})
