import { describe, expect, it } from 'vitest'
import {
  wave5E04DetailRoutes,
  wave5E04Inputs,
  wave5E04Routes,
  wave5E04SearchRoutes,
} from '../../src/platform-batches/wave5/e04.ts'

const microblog = wave5E04SearchRoutes.find(route => route.sourceName === 'Micro.blog')
const instructables = wave5E04SearchRoutes.find(route => route.sourceName === 'Instructables')
const ieee = wave5E04SearchRoutes.find(route => route.sourceName === 'IEEE Xplore')
const productHunt = wave5E04Inputs.find(([name]) => name === 'Product Hunt')?.[1]
const fourchan = wave5E04DetailRoutes.find(route => route.sourceName === '4chan')
const writeAs = wave5E04DetailRoutes.find(route => route.sourceName === 'Write.as')

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers || headers instanceof Headers || Array.isArray(headers)) throw new Error('Expected a header record')
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') result[key] = value
  }
  return result
}

describe('wave 5 batch e04', () => {
  it('keeps the verified public readers', () => {
    expect(wave5E04Routes).toEqual([])
    expect(wave5E04Inputs.map(([name]) => name)).toEqual(['Product Hunt'])
    expect(wave5E04SearchRoutes.map(route => [route.sourceName, route.flow])).toEqual([
      ['Micro.blog', 'F4'], ['Instructables', 'F4'], ['IEEE Xplore', 'F5'],
    ])
    expect(wave5E04DetailRoutes.map(route => route.sourceName)).toEqual(['Micro.blog', '4chan', 'Write.as'])
  })

  it('reads a Product Hunt category only when the feed echoes that category', async () => {
    if (!productHunt || !productHunt.readFixed) throw new Error('Missing Product Hunt category reader')
    const url = productHunt.resolve('tech', 'F3')
    if (!url) throw new Error('Missing Product Hunt category URL')
    expect(url.href).toBe('https://www.producthunt.com/feed?category=tech')
    expect(productHunt.resolve('growth', 'F3')).toBeUndefined()
    expect(productHunt.resolve('tech', 'F4')).toBeUndefined()
    const atom = `<?xml version="1.0"?><feed><id>tag:www.producthunt.com,2005:/feed?category=tech</id>
      <entry><id>tag:www.producthunt.com,2005:Post/11</id><published>2026-11-04T07:12:38-08:00</published>
      <link rel="alternate" type="text/html" href="https://www.producthunt.com/products/example"/>
      <title>Example &amp; Co</title></entry>
      <entry><id>tag:www.producthunt.com,2005:Post/12</id>
      <link rel="alternate" type="text/html" href="https://www.producthunt.com/products/example/launches/launch-1"/>
      <title>Launch</title></entry>
      <entry><id>tag:www.producthunt.com,2005:Post/13</id>
      <link rel="alternate" type="text/html" href="https://example.com/products/example"/>
      <title>Offsite</title></entry></feed>`
    const fetcher: typeof fetch = async () => new Response(atom, { status: 200 })
    await expect(productHunt.readFixed(url, fetcher)).resolves.toEqual([
      { id: '11', title: 'Example & Co', url: 'https://www.producthunt.com/products/example', publishedAt: '2026-11-04T15:12:38.000Z' },
      { id: '12', title: 'Launch', url: 'https://www.producthunt.com/products/example/launches/launch-1' },
    ])
    const other: typeof fetch = async () => new Response(atom.replace('category=tech', 'category=games'), { status: 200 })
    await expect(productHunt.readFixed(url, other)).rejects.toThrow('Product Hunt returned a different category')
  })

  it('searches Micro.blog posts and derives a title from the post text', () => {
    expect(microblog?.resolve(' coffee ')?.href).toBe('https://micro.blog/posts/search?q=coffee')
    expect(() => microblog?.resolve(' ')).toThrow('Invalid Micro.blog query')
    const body = JSON.stringify({ items: [
      { id: '1', title: '', summary: '', url: 'https://example.com/kept', date_published: '2026-01-02T03:04:05+00:00', content_html: '<p>Kept &amp; post</p>' },
      { id: '2', url: 'http://example.com/insecure', content_html: '<p>No</p>' },
      { id: '', url: 'https://example.com/blank', content_html: '<p>No</p>' },
      { id: '3', url: 'https://example.com/', content_html: '<p>Home</p>' },
    ] })
    expect(microblog?.parse(body)).toEqual([
      { id: '1', title: 'Kept & post', url: 'https://example.com/kept', publishedAt: '2026-01-02T03:04:05.000Z' },
    ])
    expect(microblog?.parse('{"items":[]}')).toEqual([])
    expect(() => microblog?.parse('{}')).toThrow('Invalid Micro.blog search')
  })

  it('searches published Instructables projects with the key published on the homepage', async () => {
    if (!instructables || !instructables.read) throw new Error('Missing Instructables search')
    const url = instructables.resolve('arduino')
    expect(url.origin).toBe('https://www.instructables.com')
    expect(url.searchParams.get('q')).toBe('arduino')
    expect(url.searchParams.get('filter_by')).toBe('status:=PUBLISHED')
    const html = '<html>{"typesenseProxy":"/api_proxy/search","typesenseApiKey":"public-search-key-fixture-value"}</html>'
    const projects = JSON.stringify({ hits: [
      { document: { id: 'ABCD1234EFGH5678', title: 'Desk lamp', urlString: 'Desk-Lamp', publishDate: 1_700_000_000_000, status: 'PUBLISHED' } },
      { document: { id: 'ABCD1234EFGH5679', title: 'Draft', urlString: 'Draft', status: 'DRAFT' } },
      { document: { id: 'short', title: 'Bad', urlString: 'Bad', status: 'PUBLISHED' } },
    ] })
    const calls: string[] = []
    const fetcher: typeof fetch = async (input, init) => {
      const address = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(address)
      if (address === 'https://www.instructables.com/') return new Response(html, { status: 200 })
      expect(headerRecord(init?.headers)['x-typesense-api-key']).toBe('public-search-key-fixture-value')
      return new Response(projects, { status: 200 })
    }
    const body = await instructables.read.get(url, fetcher, 'arduino')
    expect(calls).toEqual(['https://www.instructables.com/', url.href])
    expect(instructables.parse(body)).toEqual([
      { id: 'ABCD1234EFGH5678', title: 'Desk lamp', url: 'https://www.instructables.com/Desk-Lamp/', publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
    expect(() => instructables.parse('{}')).toThrow('Invalid Instructables search')
    await expect(instructables.read.get(url, async () => new Response('<html></html>', { status: 200 }), 'arduino'))
      .rejects.toThrow('Invalid Instructables search configuration')
  })

  it('searches IEEE Xplore and requires the submitted query in the response', async () => {
    if (!ieee || !ieee.read) throw new Error('Missing IEEE Xplore search')
    const target = ieee.resolve('transformer')
    expect(target.href).toBe('https://ieeexplore.ieee.org/rest/search')
    expect(() => ieee.resolve(' ')).toThrow('Invalid IEEE Xplore query')
    const payload = JSON.stringify({
      breadCrumbs: [{ type: 'search', children: [{ display: 'transformer', reference: 'transformer' }] }],
      records: [
        { articleNumber: '1234567', articleTitle: 'Guide for instrument transformers', documentLink: '/document/1234567/', abstract: 'A short abstract.' },
        { articleNumber: '1234568', articleTitle: 'Other paper', documentLink: '/document/999/' },
      ],
    })
    const fetcher: typeof fetch = async (_input, init) => {
      expect(init?.method).toBe('POST')
      expect(headerRecord(init?.headers).referer).toBe('https://ieeexplore.ieee.org/search/searchresult.jsp')
      if (typeof init?.body !== 'string') throw new Error('Expected JSON request body')
      expect(JSON.parse(init.body)).toMatchObject({ queryText: 'transformer', newsearch: true, rowsPerPage: 20 })
      return new Response(payload, { status: 200 })
    }
    const body = await ieee.read.get(target, fetcher, 'transformer')
    expect(ieee.parse(body, 'transformer')).toEqual([
      { id: '1234567', title: 'Guide for instrument transformers', url: 'https://ieeexplore.ieee.org/document/1234567/', summary: 'A short abstract.' },
    ])
    expect(() => ieee.parse(payload, 'capacitor')).toThrow('Invalid IEEE Xplore search')
  })

  it('reads only the retained Micro.blog post from a conversation, requiring its original ID and URL', () => {
    const route = wave5E04DetailRoutes.find(route => route.sourceName === 'Micro.blog')
    const item = { id: '100522491', title: 'Coffee', url: 'https://example.com/coffee' }
    expect(route?.resolve(item, 'F4')?.href).toBe('https://micro.blog/posts/conversation?id=100522491')
    expect(route?.resolve({ ...item, id: '../other' }, 'F4')).toBeUndefined()
    const body = JSON.stringify({ items: [
      { id: '100522492', url: 'https://example.com/reply', content_html: '<p>Reply</p>' },
      { id: item.id, url: item.url, content_html: '<p>The actual coffee post</p>' },
    ] })
    expect(route?.parse(body, item)).toEqual({ text: '<p>The actual coffee post</p>', format: 'html' })
    expect(route?.parse(body, { ...item, url: 'https://example.com/other' })).toBeUndefined()
    expect(route?.parse(JSON.stringify({ items: [{ id: '100522492', url: item.url, content_html: 'Unrelated' }] }), item)).toBeUndefined()
  })

  it('reads a 4chan post and a Write.as post from their official item APIs', () => {
    const thread = { id: '10', title: 'Paper', url: 'https://boards.4chan.org/po/thread/10#p10' }
    expect(fourchan?.resolve(thread, 'F3')?.href).toBe('https://a.4cdn.org/po/thread/10.json')
    expect(fourchan?.resolve({ id: '10', title: 'Paper', url: 'https://evil.example/po/thread/10' }, 'F3')).toBeUndefined()
    expect(fourchan?.resolve({ id: '11', title: 'Paper', url: thread.url }, 'F3')).toBeUndefined()
    expect(fourchan?.parse(JSON.stringify({ posts: [{ no: 10, com: '<p>Paper note</p>' }, { no: 11, com: '<p>Other</p>' }] }), thread))
      .toEqual({ text: '<p>Paper note</p>', format: 'html' })
    expect(fourchan?.parse(JSON.stringify({ posts: [{ no: 11, com: '<p>Other</p>' }] }), thread)).toBeUndefined()

    const post = { id: 'example-post', title: 'Example', url: 'https://write.as/blog/example-post?pk_campaign=rss-feed' }
    expect(writeAs?.resolve(post, 'F5')?.href).toBe('https://write.as/api/collections/blog/posts/example-post')
    expect(writeAs?.resolve({ id: '1', title: 'Home', url: 'https://write.as/' }, 'F5')).toBeUndefined()
    expect(writeAs?.parse(JSON.stringify({ code: 200, data: { slug: 'example-post', title: 'Example', body: 'Hello from the post.' } }), post))
      .toEqual({ text: 'Hello from the post.', format: 'text' })
    expect(writeAs?.parse(JSON.stringify({ code: 200, data: { slug: 'other', body: 'No' } }), post)).toBeUndefined()
    expect(writeAs?.parse(JSON.stringify({ code: 200, data: { id: 'post-id', slug: 'example-post', body: 'No' } }), { ...post, id: 'unrelated' })).toBeUndefined()
    expect(writeAs?.parse(JSON.stringify({ code: 200, data: { id: 'post-id', slug: 'example-post', body: 'Body' } }), { ...post, id: 'https://write.as/blog/example-post' }))
      .toEqual({ text: 'Body', format: 'text' })
  })
})
