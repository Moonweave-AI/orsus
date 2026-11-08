import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a09.ts'

function parser(sourceName: string, flow: 'F1' | 'F3' | 'F4' | 'F5') {
  const parse = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parse) throw new Error(`Missing parser: ${sourceName}/${flow}`)
  return parse
}

describe('People hot list', () => {
  const parse = parser('人民网', 'F4')

  it('keeps People articles and drops malformed rows', () => {
    expect(parse(JSON.stringify({ data1: [
      { title: ' 要闻 ', url: 'http://finance.people.com.cn/n1/2026/1104/c1004-1.html' },
      { title: 'Secure', url: 'https://www.people.com.cn/n1/2026/1104/c1.html' },
      { title: 'Off site', url: 'https://evil.test/a.html' },
      { title: '   ', url: 'http://www.people.com.cn/a.html' },
      { title: 'User', url: 'http://user@www.people.com.cn/a.html' },
      null,
    ] }))).toEqual([
      { id: 'http://finance.people.com.cn/n1/2026/1104/c1004-1.html', title: '要闻', url: 'http://finance.people.com.cn/n1/2026/1104/c1004-1.html' },
      { id: 'https://www.people.com.cn/n1/2026/1104/c1.html', title: 'Secure', url: 'https://www.people.com.cn/n1/2026/1104/c1.html' },
    ])
  })

  it('rejects a document that is not the hot list', () => {
    expect(() => parse('not json')).toThrow('Invalid People hot list')
    expect(() => parse('{}')).toThrow('Invalid People hot list')
    expect(() => parse('{"data1":{}}')).toThrow('Invalid People hot list')
  })
})

describe('People local news', () => {
  const parse = parser('人民网', 'F5')

  it('reads each provincial list and drops malformed rows', () => {
    const body = [
      'var list5=[{"title":"a];b","url":"http://tj.people.com.cn/n2/2026/1105/c1.html","desc":""}];',
      'var list6=[];',
      'var list9=[{"title":"Off","url":"https://evil.test/a"},{"title":"  ","url":"http://www.people.com.cn/a.html"}];',
    ].join('\n')
    expect(parse(body)).toEqual([
      { id: 'http://tj.people.com.cn/n2/2026/1105/c1.html', title: 'a];b', url: 'http://tj.people.com.cn/n2/2026/1105/c1.html' },
    ])
  })

  it('rejects a script that is not the local lists', () => {
    expect(() => parse('hello')).toThrow('Invalid People local news')
    expect(() => parse('var list5=')).toThrow('Invalid People local news')
    expect(() => parse('var list5={"title":"A"};')).toThrow('Invalid People local news')
    expect(() => parse('var list5=[{];')).toThrow('Invalid People local news')
    expect(() => parse('var list5={"no":1}; var other=1')).toThrow('Invalid People local news')
  })
})

describe('Xinhua modules', () => {
  const headlines = parser('新华网', 'F4')
  const news = parser('新华网', 'F5')
  const row = {
    contentId: '20261105abcdef12',
    publishUrl: 'https://www.news.cn/politics/20261105/abcdef12/c.html',
    publishTime: '2026-11-05 11:48:47',
    linkUrls: [{ linkTitle: ' 会见 ' }],
    showTitle: '<a>ignored</a>',
  }

  it('reads article rows and drops malformed ones', () => {
    expect(headlines(JSON.stringify({ datasource: [
      row,
      { contentId: 'short', publishUrl: 'https://www.news.cn/a/c.html', linkUrls: [{ linkTitle: 'Bad' }] },
      { contentId: '20261105abcdef13', publishUrl: 'https://evil.test/a', linkUrls: [{ linkTitle: 'Off' }] },
      { contentId: '20261105abcdef14', publishUrl: 'https://zj.news.cn/a/c.html', showTitle: '<b> 标题 </b>', publishTime: 'soon' },
      { contentId: '20261105abcdef15', publishUrl: 'https://user:pw@www.news.cn/a', linkUrls: [{ linkTitle: 'Secret' }] },
      null,
    ] }))).toEqual([
      { id: '20261105abcdef12', title: '会见', url: 'https://www.news.cn/politics/20261105/abcdef12/c.html', publishedAt: '2026-11-05 11:48:47' },
      { id: '20261105abcdef14', title: '标题', url: 'https://zj.news.cn/a/c.html' },
    ])
  })

  it('rejects a document that is not a module', () => {
    expect(() => headlines('not json')).toThrow('Invalid Xinhua headlines')
    expect(() => headlines('{}')).toThrow('Invalid Xinhua headlines')
    expect(() => headlines('{"datasource":{}}')).toThrow('Invalid Xinhua headlines')
    expect(() => news('[]')).toThrow('Invalid Xinhua news')
  })
})

describe('Benzinga news sitemap', () => {
  const parse = parser('Benzinga', 'F4')

  it('keeps Benzinga articles and drops other rows', () => {
    const body = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://www.benzinga.com/markets/tech/26/11/1/story</loc><news:title> Story &amp; Co </news:title><news:publication_date>2026-11-05T08:51:28+00:00</news:publication_date></url>
      <url><loc>https://evil.test/a</loc><news:title>Off</news:title></url>
      <url><loc>https://www.benzinga.com/a</loc></url>
      <url><loc>https://www.benzinga.com/b`
    expect(parse(body)).toEqual([
      { id: 'https://www.benzinga.com/markets/tech/26/11/1/story', title: 'Story & Co', url: 'https://www.benzinga.com/markets/tech/26/11/1/story', publishedAt: '2026-11-05T08:51:28+00:00' },
    ])
  })

  it('rejects a document that is not the news sitemap', () => {
    expect(() => parse('<rss></rss>')).toThrow('Invalid Benzinga news sitemap')
  })
})

describe('Game Jolt lists', () => {
  const discovery = parser('Game Jolt', 'F1')
  const communities = parser('Game Jolt', 'F3')
  const hot = parser('Game Jolt', 'F4')
  const fresh = parser('Game Jolt', 'F5')

  it('reads discovery posts, games, and communities', () => {
    const published = new Date(1792972488254).toISOString()
    expect(discovery(JSON.stringify({ payload: { creatorPosts: [
      { id: 12, leadStr: ' Hello ', url: 'https://gamejolt.com/p/hello', published_on: 1792972488254 },
      { id: 13, leadStr: 'Off', url: 'https://evil.test/p' },
      { id: 0, leadStr: 'Zero', url: 'https://gamejolt.com/p/zero' },
      { id: 14, leadStr: '   ', url: 'https://gamejolt.com/p/blank' },
    ] } }))).toEqual([{ id: '12', title: 'Hello', url: 'https://gamejolt.com/p/hello', publishedAt: published }])
    expect(hot(JSON.stringify({ payload: { games: [
      { id: 7, title: ' Altered ', slug: 'altered-earth', published_on: 1792972488254 },
      { id: 8, title: 'Bad', slug: '../x' },
      { id: 9, title: '   ', slug: 'blank' },
    ] } }))).toEqual([{ id: '7', title: 'Altered', url: 'https://gamejolt.com/games/altered-earth/7', publishedAt: published }])
    expect(fresh(JSON.stringify({ payload: { games: [{ id: 3, title: 'New', slug: 'ForestSurvival' }] } }))).toEqual([
      { id: '3', title: 'New', url: 'https://gamejolt.com/games/ForestSurvival/3' },
    ])
    expect(communities(JSON.stringify({ payload: { communities: [
      { id: 4, name: ' Bears ', path: 'Frickbears3-w9hgfd' },
      { id: 5, name: 'Bad', path: 'a/b' },
    ] } }))).toEqual([{ id: '4', title: 'Bears', url: 'https://gamejolt.com/c/Frickbears3-w9hgfd' }])
  })

  it('rejects a document that is not the requested list', () => {
    expect(() => discovery('{}')).toThrow('Invalid Game Jolt discovery')
    expect(() => discovery('{"payload":{}}')).toThrow('Invalid Game Jolt discovery')
    expect(() => hot('{"payload":{"games":{}}}')).toThrow('Invalid Game Jolt hot games')
    expect(() => fresh('not json')).toThrow('Invalid Game Jolt new games')
    expect(() => communities('{"payload":{"communities":{}}}')).toThrow('Invalid Game Jolt communities')
  })
})

describe('selected public feeds', () => {
  it('resolves bounded ids and rejects other flows', () => {
    expect(inputSources.get('Write.as')!.resolve('blog', 'F2')?.href).toBe('https://write.as/blog/feed/')
    expect(inputSources.get('Write.as')!.resolve('a', 'F2')?.href).toBe('https://write.as/a/feed/')
    expect(inputSources.get('Write.as')!.resolve('Blog', 'F2')).toBeUndefined()
    expect(inputSources.get('Write.as')!.resolve('a--b', 'F2')).toBeUndefined()
    expect(inputSources.get('Write.as')!.resolve('blog', 'F5')).toBeUndefined()

    expect(inputSources.get('SourceForge')!.resolve('sevenzip', 'F2')?.href).toBe('https://sourceforge.net/p/sevenzip/activity/feed.rss')
    expect(inputSources.get('SourceForge')!.resolve('sevenzip', 'F5')?.href).toBe('https://sourceforge.net/projects/sevenzip/rss')
    expect(inputSources.get('SourceForge')!.resolve('sevenzip-', 'F5')).toBeUndefined()
    expect(inputSources.get('SourceForge')!.resolve('../x', 'F2')).toBeUndefined()
    expect(inputSources.get('SourceForge')!.resolve('sevenzip', 'F4')).toBeUndefined()

    const follows = inputSources.get('Game Jolt')!
    expect(follows.resolve('SteveKnight', 'F2')?.href).toBe('https://gamejolt.com/site-api/web/library/games/followed/@SteveKnight')
    expect(follows.resolve('a', 'F2')).toBeUndefined()
    expect(follows.resolve('SteveKnight', 'F5')).toBeUndefined()
    expect(follows.parse!(JSON.stringify({ payload: { games: [{ id: 6, title: ' Sky ', slug: 'Skyfear' }, { id: 1, title: 'Bad' }] } }))).toEqual([
      { id: '6', title: 'Sky', url: 'https://gamejolt.com/games/Skyfear/6' },
    ])
    expect(() => follows.parse!('{"payload":{}}')).toThrow('Invalid Game Jolt follows')
  })
})
