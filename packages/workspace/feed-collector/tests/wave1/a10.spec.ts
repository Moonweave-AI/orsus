import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a10.ts'

function route(sourceName: string, flow: 'F1' | 'F3' | 'F4') {
  const parse = publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)?.parse
  if (!parse) throw new Error(`Missing parser ${sourceName} ${flow}`)
  return parse
}

describe('wave 1 group a10 public feeds', () => {
  it('reads Himalayas discovery jobs and drops malformed rows', () => {
    const parse = route('Himalayas Jobs', 'F1')
    expect(() => parse('[]')).toThrow('Invalid Himalayas jobs')
    expect(() => parse('{"jobs":{}}')).toThrow('Invalid Himalayas jobs')
    const publishedAt = new Date(1_700_000_000 * 1000).toISOString()
    expect(parse(JSON.stringify({ jobs: [
      null, 1, [],
      { title: ' ', guid: 'https://himalayas.app/companies/a/jobs/blank' },
      { title: 'Missing' },
      { title: 'Bad url', guid: '%%%' },
      { title: 'Other', guid: 'https://evil.example/job' },
      { title: 'User', guid: 'https://u:p@himalayas.app/companies/a/jobs/user' },
      { title: 'Password', guid: 'https://:pw@himalayas.app/companies/a/jobs/password' },
      { title: ' NaN ', guid: 'https://himalayas.app/companies/a/jobs/nan', pubDate: Number.NaN, excerpt: ' ' },
      { title: ' No date ', guid: 'https://himalayas.app/companies/a/jobs/nodate', pubDate: 'yesterday', excerpt: 1 },
      { title: ' Role ', guid: 'https://himalayas.app/companies/a/jobs/role', pubDate: 1_700_000_000, excerpt: ' Summary ' },
    ] }))).toEqual([
      { id: 'https://himalayas.app/companies/a/jobs/nan', title: 'NaN', url: 'https://himalayas.app/companies/a/jobs/nan' },
      { id: 'https://himalayas.app/companies/a/jobs/nodate', title: 'No date', url: 'https://himalayas.app/companies/a/jobs/nodate' },
      { id: 'https://himalayas.app/companies/a/jobs/role', title: 'Role', url: 'https://himalayas.app/companies/a/jobs/role', publishedAt, summary: 'Summary' },
    ])
  })

  it('reads Bangumi calendar rows and trending subjects', () => {
    const calendar = route('Bangumi番组计划', 'F3')
    const trending = route('Bangumi番组计划', 'F4')
    expect(() => calendar('{}')).toThrow('Invalid Bangumi calendar')
    expect(() => trending('{"data":{}}')).toThrow('Invalid Bangumi trending subjects')
    expect(calendar(JSON.stringify([
      null, { items: 'no' },
      { items: [null, 1, [], { id: 'x', name: 'S' }, { id: 1.5, name: 'F' }, { id: 0, name: 'Z' }, { id: 2, name: '  ' }, { id: 3, name_cn: ' 中文 ', name: 'JP' }, { id: 4, name: ' Only ' }] },
    ]))).toEqual([
      { id: '3', title: '中文', url: 'https://bangumi.tv/subject/3' },
      { id: '4', title: 'Only', url: 'https://bangumi.tv/subject/4' },
    ])
    expect(trending(JSON.stringify({ data: [null, { subject: { id: -1, name: 'no' } }, { subject: { id: 5, nameCN: '热' } }] }))).toEqual([
      { id: '5', title: '热', url: 'https://bangumi.tv/subject/5' },
    ])
  })

  it('reads the Fosstodon local timeline and rejects a non-list', () => {
    const parse = route('Mastodon', 'F3')
    expect(() => parse('{}')).toThrow('Invalid Mastodon statuses')
    expect(parse(JSON.stringify([{
      id: '1', visibility: 'public', sensitive: false, spoiler_text: '', content: '<p>Hello</p>',
      url: 'https://fosstodon.org/@a/1', created_at: '2026-11-05T00:00:00.000Z',
    }]))).toEqual([{ id: 'https://fosstodon.org/@a/1', title: 'Hello', url: 'https://fosstodon.org/@a/1',
      publishedAt: '2026-11-05T00:00:00.000Z', content: { format: 'html', text: '<p>Hello</p>' } }])
  })

  it('resolves selected Himalayas, category, V2EX, GitHub, and Gitee resources', () => {
    const himalayas = inputSources.get('Himalayas Jobs')!
    const remote = inputSources.get('We Work Remotely')!
    const v2ex = inputSources.get('V2EX')!
    const github = inputSources.get('GitHub中国开发者关注')!
    const gitee = inputSources.get('Gitee')!
    expect(himalayas.resolve('micro1', 'F2')?.href).toBe('https://himalayas.app/jobs/api/search?company=micro1&sort=recent')
    expect(himalayas.resolve('micro1', 'F1')).toBeUndefined()
    expect(himalayas.resolve('A', 'F2')).toBeUndefined()
    expect(himalayas.resolve('a-', 'F2')).toBeUndefined()
    expect(himalayas.resolve('a'.repeat(81), 'F2')).toBeUndefined()
    expect(remote.resolve('remote-design-jobs', 'F2')?.href).toBe('https://weworkremotely.com/categories/remote-design-jobs.rss')
    expect(remote.resolve('all-other-remote-jobs', 'F2')?.href).toBe('https://weworkremotely.com/categories/all-other-remote-jobs.rss')
    expect(remote.resolve('remote-design-jobs', 'F5')).toBeUndefined()
    expect(remote.resolve('remote-all-other-jobs', 'F2')).toBeUndefined()
    expect(v2ex.resolve('Livid', 'F5')?.href).toBe('https://www.v2ex.com/feed/member/Livid.xml')
    expect(v2ex.resolve('Livid', 'F6')).toBeUndefined()
    expect(v2ex.resolve('../x', 'F5')).toBeUndefined()
    expect(github.resolve('torvalds', 'F2')?.href).toBe('https://api.github.com/users/torvalds/received_events/public?per_page=30')
    expect(github.resolve('torvalds', 'F5')?.href).toBe('https://api.github.com/users/torvalds/events/public?per_page=30')
    expect(github.resolve('torvalds', 'F6')?.href).toBe('https://api.github.com/users/torvalds/starred?per_page=30')
    expect(github.resolve('torvalds', 'F4')).toBeUndefined()
    expect(github.resolve('a-', 'F2')).toBeUndefined()
    expect(gitee.resolve('y_project', 'F2')?.href).toBe('https://gitee.com/api/v5/users/y_project/received_events/public?limit=20')
    expect(gitee.resolve('y_project', 'F5')?.href).toBe('https://gitee.com/api/v5/users/y_project/events/public?limit=20')
    expect(gitee.resolve('y_project', 'F3')).toBeUndefined()
    expect(gitee.resolve('oschina/git-osc', 'F3')?.href).toBe('https://gitee.com/api/v5/repos/oschina/git-osc/events?limit=20')
    expect(gitee.resolve('oschina/git-osc', 'F2')).toBeUndefined()
    expect(gitee.resolve('a/../b', 'F3')).toBeUndefined()
    expect(gitee.resolve('a-', 'F5')).toBeUndefined()
    expect(publicRoutes.find(item => item.sourceName === 'Reddit' && item.flow === 'F4')?.url).toBe('https://www.reddit.com/r/popular.rss')
  })

  it('keeps Gitee repository discussions and drops other repository events', async () => {
    const read = inputSources.get('Gitee')!.readFixed!
    const items = await read(new URL('https://gitee.com/api/v5/repos/oschina/git-osc/events?limit=20'), async () => new Response(JSON.stringify([
      { id: '1', type: 'PushEvent', repo: { full_name: 'oschina/git-osc' }, payload: { title: 'Push' } },
      { id: '2', type: 'IssueEvent', repo: { full_name: 'oschina/git-osc' }, payload: { issue: { title: 'Bug', html_url: 'https://gitee.com/oschina/git-osc/issues/1' } } },
    ]), { status: 200 }))
    expect(items.map(item => item.id)).toEqual(['2'])
  })

  it('reads Gitee account events and drops malformed rows', () => {
    const parse = inputSources.get('Gitee')!.parse!
    expect(() => parse('{}')).toThrow('Invalid Gitee events')
    expect(parse(JSON.stringify([
      { id: 1, repo: { full_name: 'a/b' } },
      { id: '', repo: { full_name: 'a/b' } },
      { id: 'missing-repo', repo: { full_name: 'nope' } },
      {
        id: '1', type: 'IssueCommentEvent', created_at: '2026-11-05T09:32:04+08:00', repo: { full_name: 'y_project/RuoYi' },
        payload: { issue: { title: ' Issue ' }, comment: { html_url: 'https://gitee.com/y_project/RuoYi/issues/I#note_1' } },
      },
      {
        id: '2', repo: { full_name: 'y_project/RuoYi' }, created_at: '',
        payload: { title: ' Payload ', comment: { html_url: 'https://gitee.com/api/v5/repos/y_project/RuoYi' }, issue: { html_url: 'https://gitee.com/y_project/RuoYi/issues/I' } },
      },
      {
        id: '3', type: 'ForkEvent', repo: { full_name: 'y_project/RuoYi' },
        payload: { html_url: 'https://gitee.com/wanner215/RuoYi.git', comment: { html_url: '%%%' }, issue: { html_url: 'https://u:p@gitee.com/y_project/RuoYi' } },
      },
      {
        id: '4', repo: { full_name: 'a/b' },
        payload: { comment: { html_url: 'https://evil.example/a' }, issue: { html_url: 'https://:pw@gitee.com/a/b' } },
      },
    ]))).toEqual([
      { id: '1', title: 'Issue', url: 'https://gitee.com/y_project/RuoYi/issues/I#note_1', publishedAt: '2026-11-05T09:32:04+08:00' },
      { id: '2', title: 'Payload', url: 'https://gitee.com/y_project/RuoYi/issues/I' },
      { id: '3', title: 'ForkEvent y_project/RuoYi', url: 'https://gitee.com/wanner215/RuoYi' },
      { id: '4', title: 'Event a/b', url: 'https://gitee.com/a/b' },
    ])
  })

  it('reads GitHub events and stars through the fixed origin', async () => {
    const github = inputSources.get('GitHub中国开发者关注')!
    if (!github.readFixed) throw new Error('Missing GitHub reader')
    const events = github.resolve('torvalds', 'F5')!
    const stars = github.resolve('torvalds', 'F6')!
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json([
        null, { id: '', repo: { name: 'a/b' } }, { id: Number.NaN, repo: { name: 'a/b' } }, { id: 'no-repo' },
        { id: 9, repo: { name: 'bad' } },
        {
          id: '10', type: 'IssuesEvent', created_at: '2026-11-01T00:00:00Z', repo: { name: 'torvalds/linux' },
          payload: { issue: { title: ' Bug ', html_url: 'https://github.com/torvalds/linux/issues/1' } },
        },
        {
          id: '11', repo: { name: 'torvalds/linux' },
          payload: { pull_request: { title: ' PR ', html_url: 'https://github.com/torvalds/linux/pull/2' }, issue: { title: ' ' } },
        },
        {
          id: '12', repo: { name: 'torvalds/linux' },
          payload: { release: { name: ' v1 ', html_url: 'https://github.com/torvalds/linux/releases/v1' }, comment: { html_url: '%%%' } },
        },
        { id: '13', type: 'PushEvent', repo: { name: 'torvalds/linux' }, payload: { forkee: { html_url: 'https://evil.example/x' } } },
        { id: '14', type: '', repo: { name: 'torvalds/linux' }, payload: { html_url: 'https://u:p@github.com/torvalds/linux' } },
      ]))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json([
        { full_name: 'nope', html_url: 'https://github.com/torvalds/linux' },
        { full_name: 'torvalds/linux', html_url: 'https://api.github.com/repos/torvalds/linux' },
        { full_name: 'torvalds/linux', html_url: 'https://:pw@github.com/torvalds/linux' },
        { full_name: 'torvalds/linux', html_url: 'https://github.com/torvalds/linux', description: ' Kernel ', updated_at: '2026-11-01T00:00:00Z' },
        { full_name: 'octocat/hello', html_url: 'https://github.com/octocat/hello', description: ' ', updated_at: '' },
      ]))
    await expect(github.readFixed(events, fetcher)).rejects.toThrow('GitHub returned HTTP 503')
    await expect(github.readFixed(events, fetcher)).rejects.toThrow('Invalid GitHub events')
    expect(await github.readFixed(events, fetcher)).toEqual([
      { id: '10', title: 'Bug', url: 'https://github.com/torvalds/linux/issues/1', publishedAt: '2026-11-01T00:00:00Z' },
      { id: '11', title: 'PR', url: 'https://github.com/torvalds/linux/pull/2' },
      { id: '12', title: 'v1', url: 'https://github.com/torvalds/linux/releases/v1' },
      { id: '13', title: 'PushEvent torvalds/linux', url: 'https://github.com/torvalds/linux' },
      { id: '14', title: 'Event torvalds/linux', url: 'https://github.com/torvalds/linux' },
    ])
    await expect(github.readFixed(stars, fetcher)).rejects.toThrow('Invalid GitHub stars')
    expect(await github.readFixed(stars, fetcher)).toEqual([
      { id: 'torvalds/linux', title: 'torvalds/linux', url: 'https://github.com/torvalds/linux', publishedAt: '2026-11-01T00:00:00Z', summary: 'Kernel' },
      { id: 'octocat/hello', title: 'octocat/hello', url: 'https://github.com/octocat/hello' },
    ])
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'application/vnd.github+json' } })
  })
})
