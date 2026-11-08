import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a02.ts'

const freshlyPressed = publicRoutes.find(route => route.sourceName === 'WordPress.com' && route.flow === 'F4')?.parse
const gitlabProjects = publicRoutes.find(route => route.sourceName === 'GitLab' && route.flow === 'F4')?.parse
const substackCategory = publicRoutes.find(route => route.sourceName === 'Substack' && route.flow === 'F4')?.parse
if (!freshlyPressed || !gitlabProjects || !substackCategory) throw new Error('Missing a02 parser')

describe('wave 1 group a02 feeds', () => {
  it('keeps the verified public documents', () => {
    expect(publicRoutes.map(route => [route.sourceName, route.flow, route.url])).toEqual([
      ['Medium', 'F4', 'https://medium.com/feed/tag/technology'],
      ['Substack', 'F4', 'https://substack.com/api/v1/category/public/4/all'],
      ['WordPress.com', 'F3', 'https://wordpress.com/tag/technology/feed/'],
      ['WordPress.com', 'F4', 'https://public-api.wordpress.com/rest/v1.1/freshly-pressed/?number=10'],
      ['GitHub', 'F3', 'https://github.com/timeline'],
      ['GitLab', 'F3', 'https://gitlab.com/api/v4/projects?order_by=updated_at&sort=desc&per_page=20&simple=true'],
      ['GitLab', 'F4', 'https://gitlab.com/api/v4/projects?order_by=star_count&sort=desc&per_page=20&simple=true'],
      ['arXiv', 'F4', 'https://export.arxiv.org/api/query?search_query=all&sortBy=submittedDate&sortOrder=descending&max_results=20'],
      ['Bloomberg', 'F4', 'https://www.bloomberg.com/feeds/news.rss'],
    ])
    expect(publicRoutes.find(route => route.sourceName === 'GitLab' && route.flow === 'F3')?.parse).toBe(gitlabProjects)
  })

  it('reads WordPress.com freshly pressed posts and drops malformed rows', () => {
    expect(freshlyPressed(JSON.stringify({ posts: [
      { ID: 1, site_ID: 2, title: ' Hello ', URL: 'https://example.com/a', date: '2026-01-01T00:00:00Z' },
      { ID: 3, site_ID: 4, title: 'Http', URL: 'http://example.com/b' },
      { ID: 16, site_ID: 17, title: 'No date', URL: 'https://example.com/h', date: '' },
      { ID: 5, site_ID: 6, title: ' ', URL: 'https://example.com/c' },
      { ID: '7', site_ID: 8, title: 'Bad', URL: 'https://example.com/d' },
      { ID: 9, title: 'No site', URL: 'https://example.com/e' },
      { ID: 10, site_ID: 11, title: 'Ftp', URL: 'ftp://example.com/f' },
      { ID: 12, site_ID: 13, title: 'Creds', URL: 'https://user:pass@example.com/g' },
      { ID: 14, site_ID: 15, title: 'Broken', URL: 'not a url' },
      { ID: 18, site_ID: 19, title: 20, URL: 'https://example.com/i' },
      null,
      [],
    ] }))).toEqual([
      { id: '2:1', title: 'Hello', url: 'https://example.com/a', publishedAt: '2026-01-01T00:00:00Z' },
      { id: '4:3', title: 'Http', url: 'http://example.com/b' },
      { id: '17:16', title: 'No date', url: 'https://example.com/h' },
    ])
    expect(freshlyPressed('{"posts":[]}')).toEqual([])
    for (const body of ['null', '[]', '{}', '{"posts":{}}', '"x"', '1']) expect(() => freshlyPressed(body)).toThrow('Invalid WordPress.com freshly pressed feed')
  })

  it('reads GitLab project rows and drops malformed rows', () => {
    expect(gitlabProjects(JSON.stringify([
      { id: 1, name: ' GitLab ', web_url: 'https://gitlab.com/gitlab-org/gitlab', last_activity_at: '2026-01-01T00:00:00.000Z', description: ' Mirror ' },
      { id: 2, name: 'Bare', web_url: 'https://gitlab.com/group/bare' },
      { id: 10, name: 'Empty desc', web_url: 'https://gitlab.com/group/empty', description: '  ', last_activity_at: '' },
      { id: 'x', name: 'Bad id', web_url: 'https://gitlab.com/group/bad' },
      { id: 3, name: ' ', web_url: 'https://gitlab.com/group/blank' },
      { id: 4, name: 'No url' },
      { id: 11, web_url: 'https://gitlab.com/group/noname' },
      { id: 5, name: 'Evil', web_url: 'https://gitlab.com.evil/x' },
      { id: 6, name: 'Root', web_url: 'https://gitlab.com/' },
      { id: 7, name: 'Http', web_url: 'http://gitlab.com/group/http' },
      { id: 8, name: 'Creds', web_url: 'https://user:pass@gitlab.com/group/creds' },
      { id: 9, name: 'Broken', web_url: 'not a url' },
      null,
      [],
      'x',
    ]))).toEqual([
      { id: '1', title: 'GitLab', url: 'https://gitlab.com/gitlab-org/gitlab', publishedAt: '2026-01-01T00:00:00.000Z', summary: 'Mirror' },
      { id: '2', title: 'Bare', url: 'https://gitlab.com/group/bare' },
      { id: '10', title: 'Empty desc', url: 'https://gitlab.com/group/empty' },
    ])
    expect(gitlabProjects('[]')).toEqual([])
    for (const body of ['{}', '"x"', 'null']) expect(() => gitlabProjects(body)).toThrow('Invalid GitLab projects feed')
    expect(inputSources.get('GitLab')?.parse).toBe(gitlabProjects)
  })

  it('reads Substack category publications and drops malformed rows', () => {
    expect(substackCategory(JSON.stringify({ publications: [
      { id: 1, name: ' Top ', base_url: 'https://blog.example.com', hero_text: ' Hello ' },
      { id: 2, name: 'Plain', base_url: 'https://plain.example.com', hero_text: '  ' },
      { id: 3, name: 'No text', base_url: 'https://notext.example.com' },
      { id: '4', name: 'Bad', base_url: 'https://bad.example.com' },
      { id: 5, name: ' ', base_url: 'https://blank.example.com' },
      { id: 8, base_url: 'https://noname.example.com' },
      { id: 6, name: 'Http', base_url: 'http://http.example.com' },
      { id: 7, name: 'Broken', base_url: 'not a url' },
      { id: 9, name: 'Creds', base_url: 'https://user:pass@example.com/a' },
      null,
    ] }))).toEqual([
      { id: '1', title: 'Top', url: 'https://blog.example.com/', summary: 'Hello' },
      { id: '2', title: 'Plain', url: 'https://plain.example.com/' },
      { id: '3', title: 'No text', url: 'https://notext.example.com/' },
    ])
    expect(substackCategory('{"publications":[]}')).toEqual([])
    for (const body of ['{}', '[]', 'null']) expect(() => substackCategory(body)).toThrow('Invalid Substack category feed')
  })

  it('resolves a GitHub account activity feed and rejects other ids', () => {
    const github = inputSources.get('GitHub')
    expect(github?.resolve('torvalds', 'F5')?.href).toBe('https://github.com/torvalds.atom')
    expect(github?.resolve('a', 'F5')?.href).toBe('https://github.com/a.atom')
    expect(github?.resolve('a-b', 'F5')?.href).toBe('https://github.com/a-b.atom')
    for (const input of ['-a', 'a-', 'a.b', 'a/b', '']) expect(github?.resolve(input, 'F5')).toBeUndefined()
    expect(github?.resolve('torvalds', 'F2')).toBeUndefined()
    expect(github?.fixedOrigin).toBe('https://github.com')
    expect(github?.flows).toEqual(['F5'])
  })

  it('resolves a GitLab starred-project list and rejects other ids', () => {
    const gitlab = inputSources.get('GitLab')
    expect(gitlab?.resolve('dzaporozhets', 'F6')?.href).toBe('https://gitlab.com/api/v4/users/dzaporozhets/starred_projects?per_page=20&simple=true')
    expect(gitlab?.resolve('a.b_c-d', 'F6')?.href).toBe('https://gitlab.com/api/v4/users/a.b_c-d/starred_projects?per_page=20&simple=true')
    for (const input of ['../x', 'a/b', 'a..b', 'a.', 'a-', 'a_', '.hidden', '']) expect(gitlab?.resolve(input, 'F6')).toBeUndefined()
    expect(gitlab?.resolve('dzaporozhets', 'F5')).toBeUndefined()
    expect(gitlab?.fixedOrigin).toBe('https://gitlab.com')
    expect(gitlab?.flows).toEqual(['F6'])
  })
})
