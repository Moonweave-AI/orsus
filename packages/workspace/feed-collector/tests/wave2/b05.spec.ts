import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b05.ts'

const artstation = publicRoutes.find(route => route.sourceName === 'ArtStation' && route.flow === 'F1')!.parse!
const bahamut = publicRoutes.find(route => route.sourceName === 'Bahamut巴哈姆特' && route.flow === 'F4')!.parse!
const brunch = inputSources.get('Kakao Brunchstory')!.parse!
const goodreads = inputSources.get('Goodreads')!.parse!

describe('b05 public parsers', () => {
  it('reads ArtStation projects and drops malformed rows', () => {
    const body = JSON.stringify({ data: [
      { id: 12, title: '  Corridor  ', url: 'https://www.artstation.com/artwork/b0B5en', user: { username: 'daeinlee' } },
      { id: 13, title: 'Plain', url: 'https://www.artstation.com/artwork/vz9JNE' },
      { id: 0, title: 'Zero', url: 'https://www.artstation.com/artwork/aaaa' },
      { id: 1.5, title: 'Fraction', url: 'https://www.artstation.com/artwork/bbbb' },
      { id: 14, title: '  ', url: 'https://www.artstation.com/artwork/cccc' },
      { id: 15, title: 'Http', url: 'http://www.artstation.com/artwork/dddd' },
      { id: 16, title: 'Elsewhere', url: 'https://example.com/artwork/eeee' },
    ] })
    expect(artstation(body)).toEqual([
      { id: '12', title: 'Corridor', url: 'https://www.artstation.com/artwork/b0B5en', summary: 'daeinlee' },
      { id: '13', title: 'Plain', url: 'https://www.artstation.com/artwork/vz9JNE' },
    ])
    expect(() => artstation('{}')).toThrow('Invalid ArtStation projects')
    expect(() => artstation('[]')).toThrow('Invalid ArtStation projects')
  })

  it('reads Bahamut hot threads and drops malformed rows', () => {
    const body = JSON.stringify([
      { bsn: 36390, snA: '23329', title: '  胜利女神  ' },
      { bsn: 1, snA: '2', title: 'Short' },
      { bsn: 0, snA: '3', title: 'Zero' },
      { bsn: 4, snA: 'nope', title: 'Bad id' },
      { bsn: 5, snA: '6', title: '  ' },
    ])
    expect(bahamut(body)).toEqual([
      { id: '36390-23329', title: '胜利女神', url: 'https://forum.gamer.com.tw/C.php?bsn=36390&snA=23329' },
      { id: '1-2', title: 'Short', url: 'https://forum.gamer.com.tw/C.php?bsn=1&snA=2' },
    ])
    expect(() => bahamut('{}')).toThrow('Invalid Bahamut rank')
  })

  it('reads Brunch articles and writer rankings', () => {
    const articles = JSON.stringify({ data: { list: [
      { no: 554, profileId: 'essaytowin', title: '  弟弟  ', status: 'publish', private: false, publishTime: 1700000000000, contentSummary: '  Summary  ' },
      { article: { no: 64, profileId: '2qK', title: '海边', status: 'publish', publishTime: 0 } },
      { no: 1, profileId: 'hidden', title: 'Secret', status: 'publish', private: true },
      { no: 2, profileId: 'draft', title: 'Draft', status: 'draft' },
      { no: 3, profileId: 'bad id', title: 'Bad', status: 'publish' },
      { no: 0, profileId: 'zero', title: 'Zero', status: 'publish' },
      { no: 4, profileId: 'blank', title: '  ', status: 'publish' },
    ] } })
    expect(brunch(articles)).toEqual([
      { id: 'essaytowin/554', title: '弟弟', url: 'https://brunch.co.kr/@essaytowin/554', publishedAt: '2023-11-14T22:13:20.000Z', summary: 'Summary' },
      { id: '2qK/64', title: '海边', url: 'https://brunch.co.kr/@2qK/64' },
    ])
    const writers = JSON.stringify({ data: { profileList: [
      { userId: '7HEL', profileId: 'essaytowin', userName: '  Essay  ' },
      { userId: 'x', profileId: 'short', userName: 'Short' },
      { userId: 'ABCD', profileId: 'no name', userName: '  ' },
    ] } })
    expect(brunch(writers)).toEqual([{ id: '7HEL', title: 'Essay', url: 'https://brunch.co.kr/@essaytowin' }])
    expect(() => brunch('{}')).toThrow('Invalid Brunch articles')
    expect(() => brunch('{"data":{"profileList":{}}}')).toThrow('Invalid Brunch writers')
  })

  it('reads Goodreads search hits and drops malformed rows', () => {
    const body = JSON.stringify([
      { bookId: '44767458', title: '  Dune  ', bookUrl: '/book/show/44767458-dune', author: { name: ' Frank Herbert ' } },
      { bookId: '3', title: 'Bare', bookUrl: '/book/show/3' },
      { bookId: '9', title: 'Wrong', bookUrl: '/book/show/8-other' },
      { bookId: 'x', title: 'Bad', bookUrl: '/book/show/x' },
      { bookId: '4', title: '  ', bookUrl: '/book/show/4' },
    ])
    expect(goodreads(body)).toEqual([
      { id: '44767458', title: 'Dune', url: 'https://www.goodreads.com/book/show/44767458-dune', summary: 'Frank Herbert' },
      { id: '3', title: 'Bare', url: 'https://www.goodreads.com/book/show/3' },
    ])
    expect(() => goodreads('{}')).toThrow('Invalid Goodreads search')
  })
})

describe('b05 input resolvers', () => {
  it('reads articles syndicated by the selected Ameba blog', async () => {
    const adapter = inputSources.get('Ameba Blog')
    const url = adapter?.resolve('staff', 'F2')
    if (!url || !adapter?.readFixed) throw new Error('Missing Ameba blog reader')
    const link = 'https://ameblo.jp/staff/entry-12983099026.html'
    const rss = `<rss version="2.0"><channel><title>Staff blog</title><link>https://ameblo.jp/staff/</link>
      <description>Ameba updates</description><item><title>New update</title><link>${link}</link></item></channel></rss>`
    await expect(adapter.readFixed(url, async () => new Response(rss))).resolves.toEqual([
      { id: link, title: 'New update', url: link, mediaType: 'article', sourceName: 'Staff blog' },
    ])
    await expect(adapter.readFixed(url, async () => new Response(rss.replace('/staff/entry-', '/another/entry-'))))
      .rejects.toThrow('Invalid Ameba article identity')
  })

  it('resolves selected public ids', () => {
    expect(inputSources.get('Investing.com')!.resolve('Crypto', 'F2')?.href).toBe('https://www.investing.com/rss/news_301.rss')
    expect(inputSources.get('ArtStation')!.resolve('wlop', 'F3')?.href).toBe('https://www.artstation.com/api/v2/search/projects.json?page=1&per_page=20&query=wlop')
    expect(inputSources.get('Goodreads')!.resolve('Dune', 'F3')?.href).toBe('https://www.goodreads.com/book/auto_complete?format=json&q=Dune')
    expect(inputSources.get('Ameba Blog')!.resolve('staff', 'F5')?.href).toBe('https://rssblog.ameba.jp/staff/rss20.xml')
    expect(inputSources.get('Ameba Blog')!.resolve('staff', 'F2')?.href).toBe('https://rssblog.ameba.jp/staff/rss20.xml')
    expect(inputSources.get('Kakao Brunchstory')!.resolve('essay', 'F1')?.href).toBe('https://api.brunch.co.kr/v1/search/article?q=essay&page=1&pageSize=20')
    expect(inputSources.get('Kakao Brunchstory')!.resolve('essay', 'F4')?.href).toBe('https://api.brunch.co.kr/v1/top/keyword/essay')
    expect(inputSources.get('Kakao Brunchstory')!.resolve('essaytowin', 'F5')?.href).toBe('https://api.brunch.co.kr/v1/article/@essaytowin?listSize=20')
    expect(inputSources.get('PTT')!.resolve('NBA', 'F3')?.href).toBe('https://www.ptt.cc/atom/NBA.xml')
  })

  it('rejects other flows and unbounded ids', () => {
    const cases: readonly [string, string, 'F1' | 'F2' | 'F3' | 'F4' | 'F5'][] = [
      ['Investing.com', 'all', 'F2'],
      ['Investing.com', 'forex', 'F5'],
      ['ArtStation', '../wlop', 'F3'],
      ['ArtStation', 'wlop', 'F1'],
      ['Goodreads', 'a/b', 'F3'],
      ['Ameba Blog', '-staff', 'F5'],
      ['Ameba Blog', 'staff', 'F1'],
      ['Kakao Brunchstory', 'a', 'F5'],
      ['Kakao Brunchstory', 'essay', 'F2'],
      ['PTT', 'a', 'F3'],
      ['PTT', 'NBA', 'F4'],
    ]
    for (const [name, input, flow] of cases) expect(inputSources.get(name)!.resolve(input, flow)).toBeUndefined()
  })
})
