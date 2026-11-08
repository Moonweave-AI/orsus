import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a04.ts'

function parser(sourceName: string) {
  const parse = publicRoutes.find(route => route.sourceName === sourceName && route.flow === 'F4')?.parse
  if (!parse) throw new Error(`Missing parser: ${sourceName}`)
  return parse
}

describe('Leiphone newsflash', () => {
  const parse = parser('雷峰网')

  it('keeps Leiphone articles and drops malformed rows', () => {
    expect(parse(JSON.stringify({ article: [
      { title: ' Story ', url: 'https://www.leiphone.com/category/ai/a.html?x=1' },
      { title: 'Off site', url: 'https://evil.test/a.html' },
      { title: 'Insecure', url: 'http://www.leiphone.com/a.html' },
      { title: 'User', url: 'https://user@www.leiphone.com/a.html' },
      { title: 'Secret', url: 'https://:pw@www.leiphone.com/a.html' },
      { title: 'Root', url: 'https://www.leiphone.com/' },
      { title: 'Broken', url: 'not a url' },
      { title: '   ', url: 'https://www.leiphone.com/a.html' },
      null,
    ] }))).toEqual([{ id: 'https://www.leiphone.com/category/ai/a.html?x=1', title: 'Story', url: 'https://www.leiphone.com/category/ai/a.html?x=1' }])
  })

  it('rejects a document that is not a newsflash list', () => {
    expect(() => parse('{}')).toThrow('Invalid Leiphone newsflash')
    expect(() => parse('[]')).toThrow('Invalid Leiphone newsflash')
    expect(() => parse('{"article":{}}')).toThrow('Invalid Leiphone newsflash')
  })
})

describe('TMTPost hot ranking', () => {
  const parse = parser('钛媒体')
  const published = new Date(1793666617 * 1000).toISOString()

  it('reads referenced posts and drops malformed rows', () => {
    const payload = [
      { getHotPostList: 1 },
      { data: 2 },
      [3, 4, 5, 6, 8, 20, 23],
      { post_guid: 7, title: 8, time_published: 9, short_url: 10 },
      { post_guid: 11, title: 12, time_published: 13, short_url: 14 },
      { post_guid: 15, title: 7 },
      { post_guid: 17, title: 18 },
      8190976,
      ' Hot ',
      1793666617,
      'https://www.tmtpost.com/8190976.html',
      'nope',
      'Bad',
      '1793666617',
      'https://www.tmtpost.com/nope.html',
      '8190001',
      '   ',
      '8190002',
      'Fallback',
      'https://evil.test/8190002.html',
      { post_guid: 21, title: 22, time_published: 15, short_url: 19 },
      '8190003',
      'Wrong host',
      { post_guid: 24, title: 25, short_url: 26 },
      '8190004',
      'Wrong path',
      'https://www.tmtpost.com/other.html',
    ]
    expect(parse(JSON.stringify(payload))).toEqual([
      { id: '8190976', title: 'Hot', url: 'https://www.tmtpost.com/8190976.html', publishedAt: published },
      { id: '8190002', title: 'Fallback', url: 'https://www.tmtpost.com/8190002.html' },
      { id: '8190003', title: 'Wrong host', url: 'https://www.tmtpost.com/8190003.html' },
      { id: '8190004', title: 'Wrong path', url: 'https://www.tmtpost.com/8190004.html' },
    ])
  })

  it('rejects a payload without the hot list', () => {
    expect(() => parse('{}')).toThrow('Invalid TMTPost hot list')
    expect(() => parse('[]')).toThrow('Invalid TMTPost hot list')
    expect(() => parse('[1,{"getHotPostList":0}]')).toThrow('Invalid TMTPost hot list')
    expect(() => parse('[{"getHotPostList":1},{"data":"no"}]')).toThrow('Invalid TMTPost hot list')
  })
})

describe('selected public feeds', () => {
  it('resolves bounded account feeds and rejects other ids', () => {
    const moegirl = inputSources.get('萌娘百科')!.resolve('博丽灵梦', 'F5')!
    expect(moegirl.origin).toBe('https://zh.moegirl.org.cn')
    expect(moegirl.searchParams.get('action')).toBe('feedcontributions')
    expect(moegirl.searchParams.get('user')).toBe('博丽灵梦')
    expect(moegirl.searchParams.get('feedformat')).toBe('atom')
    expect(inputSources.get('萌娘百科')!.resolve('AnnAngela', 'F5')?.searchParams.get('user')).toBe('AnnAngela')
    expect(inputSources.get('萌娘百科')!.resolve('../x', 'F5')).toBeUndefined()
    expect(inputSources.get('萌娘百科')!.resolve('博丽灵梦', 'F4')).toBeUndefined()

    expect(inputSources.get('Vimeo')!.resolve('filmsupply', 'F5')?.href).toBe('https://vimeo.com/filmsupply/videos/rss')
    expect(inputSources.get('Vimeo')!.resolve('a/b', 'F5')).toBeUndefined()
    expect(inputSources.get('Vimeo')!.resolve('filmsupply', 'F1')).toBeUndefined()

    expect(inputSources.get('Lobsters')!.resolve('pushcx', 'F5')?.href).toBe('https://lobste.rs/~pushcx/stories.rss')
    expect(inputSources.get('Lobsters')!.resolve('a'.repeat(26), 'F5')).toBeUndefined()
    expect(inputSources.get('Lobsters')!.resolve('pushcx', 'F4')).toBeUndefined()

    expect(inputSources.get('Bear Blog')!.resolve('Herman', 'F5')?.href).toBe('https://herman.bearblog.dev/feed/')
    expect(inputSources.get('Bear Blog')!.resolve('my-blog', 'F5')?.href).toBe('https://my-blog.bearblog.dev/feed/')
    expect(inputSources.get('Bear Blog')!.resolve('a--b', 'F5')).toBeUndefined()
    expect(inputSources.get('Bear Blog')!.resolve('herman', 'F2')).toBeUndefined()

    expect(inputSources.get('LessWrong')!.resolve('Habryka', 'F5')?.searchParams.get('user')).toBe('habryka')
    expect(inputSources.get('LessWrong')!.resolve('not a slug', 'F5')).toBeUndefined()
    expect(inputSources.get('LessWrong')!.resolve('habryka', 'F1')).toBeUndefined()
    expect(inputSources.get('Alignment Forum')!.resolve('vanessa-kosoy', 'F5')?.origin).toBe('https://www.alignmentforum.org')
    expect(inputSources.get('Alignment Forum')!.resolve('vanessa-kosoy', 'F4')).toBeUndefined()
  })

  it('reads forum posts for the resolved account and drops malformed rows', async () => {
    for (const [name, origin] of [['LessWrong', 'https://www.lesswrong.com'], ['Alignment Forum', 'https://www.alignmentforum.org']] as const) {
      const adapter = inputSources.get(name)
      const url = adapter?.resolve('habryka', 'F5')
      if (!adapter?.readFixed || !url) throw new Error(`Missing reader: ${name}`)
      const fetch = vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ data: { user: { result: { _id: 'AF8f5ZFEFfWYpcfB6' } } } }))
        .mockResolvedValueOnce(Response.json({ data: { posts: { results: [
          { _id: 'abcd1234', title: ' Post ', slug: 'a-post', postedAt: '2026-11-04T11:25:12.266Z' },
          { _id: 'abcd1236', title: 'Plain', slug: 'Not_Slug', postedAt: 1 },
          { _id: 'short', title: 'Bad id' },
          { _id: 'abcd1235', title: '   ' },
          'nope',
        ] } } }))
      expect(await adapter.readFixed(url, fetch)).toEqual([
        { id: 'abcd1234', title: 'Post', url: `${origin}/posts/abcd1234/a-post`, publishedAt: '2026-11-04T11:25:12.266Z' },
        { id: 'abcd1236', title: 'Plain', url: `${origin}/posts/abcd1236` },
      ])
      expect(JSON.stringify(fetch.mock.calls[0])).toContain(`${origin}/graphql`)
      expect(JSON.stringify(fetch.mock.calls[0])).toContain('habryka')
      expect(JSON.stringify(fetch.mock.calls[1])).toContain('AF8f5ZFEFfWYpcfB6')
    }
  })

  it('rejects an unexpected forum document', async () => {
    const adapter = inputSources.get('LessWrong')!
    const url = adapter.resolve('habryka', 'F5')!
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(adapter.readFixed!(url, fetch)).rejects.toThrow('Invalid LessWrong user posts')
    fetch.mockReset()
      .mockResolvedValueOnce(Response.json({ data: { user: { result: null } } }))
    await expect(adapter.readFixed!(url, fetch)).rejects.toThrow('Invalid LessWrong user posts')
    fetch.mockReset()
      .mockResolvedValueOnce(Response.json({ data: { user: { result: { _id: 'short' } } } }))
    await expect(adapter.readFixed!(url, fetch)).rejects.toThrow('Invalid LessWrong user posts')
    fetch.mockReset()
      .mockResolvedValueOnce(Response.json({ data: { user: { result: { _id: 'AF8f5ZFEFfWYpcfB6' } } } }))
      .mockResolvedValueOnce(new Response('no', { status: 503 }))
    await expect(adapter.readFixed!(url, fetch)).rejects.toThrow('Invalid LessWrong user posts')
    fetch.mockReset()
      .mockResolvedValueOnce(Response.json({ data: { user: { result: { _id: 'AF8f5ZFEFfWYpcfB6' } } } }))
      .mockResolvedValueOnce(Response.json({ data: { posts: { results: {} } } }))
    await expect(adapter.readFixed!(url, fetch)).rejects.toThrow('Invalid LessWrong user posts')
    await expect(adapter.readFixed!(new URL('https://www.lesswrong.com/graphql?user=../x'), fetch)).rejects.toThrow('Invalid LessWrong user posts')
    await expect(adapter.readFixed!(new URL('https://www.lesswrong.com/graphql'), fetch)).rejects.toThrow('Invalid LessWrong user posts')
  })
})
