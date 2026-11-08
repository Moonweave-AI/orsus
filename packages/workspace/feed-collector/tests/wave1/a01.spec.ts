import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a01.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)!

describe('a01 public parsers', () => {
  it('keeps IT Home daily-rank rows and drops malformed ones', () => {
    const parse = route('IT之家', 'F4').parse!
    expect(parse(JSON.stringify({ channel48rank: [
      { newsid: 1022459, title: ' Rank ', url: '/1/022/459.htm', postdate: '2026-11-04T22:49:55.467' },
      { newsid: 1, title: 'Bad', url: 'https://evil.test/a' },
      { newsid: 0, title: 'Zero', url: '/1/000/000.htm' },
    ] }))).toEqual([{ id: '1022459', title: 'Rank', url: 'https://www.ithome.com/1/022/459.htm', publishedAt: '2026-11-04T22:49:55.467' }])
    expect(() => parse('{}')).toThrow('Invalid IT Home rank')
  })

  it('keeps Jiqizhixin articles and rejects a non-list document', () => {
    const parse = route('机器之心', 'F5').parse!
    const article = { id: '9c9c4644-41f5-48da-9fdf-12ea2451d80c', title: ' Agent ', slug: '2026-11-05-10', publishedAt: '2026/11/05 16:40' }
    expect(parse(JSON.stringify({ success: true, articles: [article, { id: 'not-a-uuid', title: 'Bad', slug: '../x' }] }))).toEqual([{
      id: article.id, title: 'Agent', url: 'https://www.jiqizhixin.com/articles/2026-11-05-10', publishedAt: '2026/11/05 16:40',
    }])
    expect(() => parse(JSON.stringify({ success: false, articles: [] }))).toThrow('Invalid Jiqizhixin articles')
    expect(route('机器之心', 'F4').url).toBe(route('机器之心', 'F5').url)
  })

  it('keeps Chinese blog posts and drops untitled slugs', () => {
    const parse = route('HuggingFace中文社区', 'F5').parse!
    expect(parse(JSON.stringify({ allBlogs: [
      { slug: 'torch-mlp', title: ' Torch ', publishedAt: '2026-06-11T00:00:00.994Z' },
      { slug: '../secret', title: 'Bad' },
    ] }))).toEqual([{ id: 'torch-mlp', title: 'Torch', url: 'https://huggingface.co/blog/zh/torch-mlp', publishedAt: '2026-06-11T00:00:00.994Z' }])
    expect(() => parse('{"posts":[]}')).toThrow('Invalid Hugging Face Chinese blog')
  })

  it('keeps chart videos and rejects a document without video rows', () => {
    const parse = route('YouTube', 'F4').parse!
    const body = JSON.stringify({ contents: { sectionListRenderer: { contents: [{
      musicAnalyticsSectionRenderer: { content: { videos: [{ videoViews: [
        { id: '-5ZXrO_lYSA', title: ' Chart ' },
        { id: 'short', title: 'Bad' },
      ] }] } } }] } } })
    expect(parse(body)).toEqual([{ id: '-5ZXrO_lYSA', title: 'Chart', url: 'https://www.youtube.com/watch?v=-5ZXrO_lYSA' }])
    expect(() => parse('{"contents":{}}')).toThrow('Invalid YouTube chart')
    expect(route('YouTube', 'F4').url).not.toContain('rsshub.app')
  })

  it('keeps Algolia stories for newest and selected authors', () => {
    const parse = route('Hacker News', 'F3').parse!
    expect(parse(JSON.stringify({ hits: [
      { objectID: '50376689', title: ' Story ', created_at: '2026-11-05T00:00:00.000Z' },
      { objectID: 'x', title: 'Bad' },
    ] }))).toEqual([{ id: '50376689', title: 'Story', url: 'https://news.ycombinator.com/item?id=50376689', publishedAt: '2026-11-05T00:00:00.000Z' }])
    expect(() => parse('{"hits":{}}')).toThrow('Invalid Hacker News stories')
    const author = inputSources.get('Hacker News')!
    expect(author.resolve('pg', 'F5')?.href).toBe('https://hn.algolia.com/api/v1/search_by_date?tags=story,author_pg&hitsPerPage=20')
    expect(author.resolve('../pg', 'F5')).toBeUndefined()
    expect(author.resolve('pg', 'F3')).toBeUndefined()
  })
})

describe('a01 input resolvers', () => {
  it('selects Hugging Face follows and likes for one username', () => {
    const adapter = inputSources.get('HuggingFace中文社区')!
    expect(adapter.resolve('clem', 'F2')?.href).toBe('https://huggingface.co/api/users/clem/following')
    expect(adapter.resolve('clem', 'F6')?.href).toBe('https://huggingface.co/api/users/clem/likes')
    expect(adapter.resolve('bad/name', 'F2')).toBeUndefined()
    expect(adapter.resolve('clem', 'F5')).toBeUndefined()
    const parse = adapter.parse!
    expect(parse(JSON.stringify([
      { user: 'Jundot', fullname: ' Jun ' },
      { user: '../x' },
      { createdAt: '2026-11-04T19:45:24.000Z', repo: { name: 'org/model', type: 'model' } },
      { repo: { name: 'org/data', type: 'dataset' } },
      { repo: { name: '../x', type: 'model' } },
    ]))).toEqual([
      { id: 'Jundot', title: 'Jun', url: 'https://huggingface.co/Jundot' },
      { id: 'model:org/model', title: 'org/model', url: 'https://huggingface.co/org/model', publishedAt: '2026-11-04T19:45:24.000Z' },
      { id: 'dataset:org/data', title: 'org/data', url: 'https://huggingface.co/datasets/org/data' },
    ])
    expect(() => parse('{}')).toThrow('Invalid Hugging Face activity')
  })

  it('discovers Discourse RSS paths and rejects unsafe site URLs', () => {
    const adapter = inputSources.get('Discourse论坛通用')!
    expect(adapter.resolve('https://meta.discourse.org', 'F3')?.href).toBe('https://meta.discourse.org/latest.rss')
    expect(adapter.resolve('https://meta.discourse.org/', 'F4')?.href).toBe('https://meta.discourse.org/top.rss')
    expect(adapter.resolve('https://linux.do', 'F5')?.href).toBe('https://linux.do/posts.rss')
    expect(adapter.resolve('https://meta.discourse.org/u/sam', 'F5')?.href).toBe('https://meta.discourse.org/u/sam/activity.rss')
    expect(adapter.resolve('https://meta.discourse.org/u/sam', 'F3')).toBeUndefined()
    expect(adapter.resolve('https://meta.discourse.org', 'F2')).toBeUndefined()
    for (const input of ['http://meta.discourse.org', 'https://user:pass@meta.discourse.org', 'https://meta.discourse.org/latest', 'https://meta.discourse.org/u/../activity', 'not a url']) {
      expect(adapter.resolve(input, 'F3')).toBeUndefined()
    }
  })

  it('selects a Stack Exchange user feed on an allowed host', () => {
    const adapter = inputSources.get('Stack Exchange Network')!
    expect(adapter.resolve('stackoverflow.com/22656', 'F5')?.href).toBe('https://stackoverflow.com/feeds/user/22656')
    expect(adapter.resolve('academia.stackexchange.com/42', 'F5')?.href).toBe('https://academia.stackexchange.com/feeds/user/42')
    expect(adapter.resolve('mathoverflow.net/10', 'F5')?.href).toBe('https://mathoverflow.net/feeds/user/10')
    expect(adapter.resolve('notstackoverflow.com/1', 'F5')).toBeUndefined()
    expect(adapter.resolve('stackoverflow.com/0', 'F5')).toBeUndefined()
    expect(adapter.resolve('stackoverflow.com/22656', 'F4')).toBeUndefined()
  })
})
