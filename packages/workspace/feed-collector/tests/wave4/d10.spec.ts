/** SourceForge scope and Kaggle's public discussion and native query operations. */
import { describe, expect, it, vi } from 'vitest'
import {
  wave4D10Inputs, wave4D10NativeDetails, wave4D10NativeSearch, wave4D10Routes,
} from '../../src/platform-batches/wave4/d10.ts'

it('resolves a retained Papers with Code Following item to the exact paper reader', () => {
  const detail = wave4D10NativeDetails.find(route => route.sourceName === 'Papers with Code')
  const item = { id: 'arxiv:1706.03762', title: 'Attention Is All You Need', url: 'https://paperswithcode.co/paper/1706.03762' }
  expect(detail?.resolve(item, 'F2')?.href).toBe('https://paperswithcode.co/api/v1/research/papers/1706.03762/read')
  expect(detail?.resolve({ ...item, id: 'arxiv:1706.03761' }, 'F2')).toBeUndefined()
  expect(detail?.resolve({ ...item, id: 'paper:21', url: 'https://paperswithcode.co/paper/21' }, 'F2')?.href)
    .toBe('https://paperswithcode.co/api/v1/research/papers/21/read')
})

const TOPIC = {
  id: 156180, title: 'Missing data?', url: '/datasets/zillow/zecon/discussion/156180',
  postDate: '2020-06-04T17:46:15.732050500Z', content: '<p>Some rows are empty.</p>',
}
const COMMENT = {
  id: 1022420, authorName: 'Ada', postDate: '2020-09-22T14:18:53.357Z', content: '<p>I saw this too.</p>',
}
const KAGGLE = wave4D10Inputs.get('Kaggle')!
const SOURCEFORGE = wave4D10Inputs.get('SourceForge')!

describe('SourceForge official feeds', () => {
  it('keeps the weekly downloads rank and excludes the preceding all-time table', () => {
    const weekly = '<div><h2>Most downloads last week</h2></div><table>'
      + '<thead><tr><th scope="col">Downloads</th></tr></thead><tbody>'
      + '<tr><td>1</td><td><a href="/projects/corefonts">Microsoft&#39;s TrueType core fonts</a></td><td>3.2M</td></tr>'
      + '<tr><td>2</td><td><a href="/projects/openofficeorg.mirror">Apache OpenOffice</a></td><td>580.1K</td></tr>'
      + '</tbody></table>'
    const route = wave4D10Routes.find(route => route.sourceName === 'SourceForge')!
    expect(route.parse?.('<h2>Most downloads</h2><table><tr><td>Unrelated</td></tr></table>' + weekly)).toEqual([
      { id: 'corefonts', title: "Microsoft's TrueType core fonts", url: 'https://sourceforge.net/projects/corefonts/', summary: '#1 · 3.2M downloads last week' },
      { id: 'openofficeorg.mirror', title: 'Apache OpenOffice', url: 'https://sourceforge.net/projects/openofficeorg.mirror/', summary: '#2 · 580.1K downloads last week' },
    ])
    expect(() => route.parse?.(weekly.replace('<td>2</td>', '<td>9</td>'))).toThrow('Invalid SourceForge')
    expect(() => route.parse?.(weekly.replace('Most downloads last week', 'Most downloads all time'))).toThrow('Invalid SourceForge')
  })

  it('reads only a selected discussion tool and rejects a response for another forum', async () => {
    const url = SOURCEFORGE.resolve('keepass/discussion', 'F3')!
    expect(url.href).toBe('https://sourceforge.net/p/keepass/discussion/feed.rss')
    expect(SOURCEFORGE.resolve('keepass/discussion/329220', 'F3')?.href)
      .toBe('https://sourceforge.net/p/keepass/discussion/329220/feed.rss')
    expect(SOURCEFORGE.resolve('keepass/../discussion', 'F3')).toBeUndefined()
    const rss = '<rss version="2.0"><channel><title>Recent posts to Discussion</title><item>'
      + '<guid>post-2</guid><title>Keepass issue</title><link>https://sourceforge.net/p/keepass/discussion/329220/thread/abc/#2</link>'
      + '</item></channel></rss>'
    await expect(SOURCEFORGE.readFixed?.(url, async () => new Response(rss))).resolves.toMatchObject([{ id: 'post-2', title: 'Keepass issue' }])
    await expect(SOURCEFORGE.readFixed?.(url, async () => new Response(rss.replace('keepass/discussion/329220', 'another/discussion/329220')))).rejects.toThrow('Invalid SourceForge')
  })
})

describe('Kaggle native discussions', () => {
  it('pages dataset topics through the same resource and deduplicates overlaps', async () => {
    const url = KAGGLE.resolve('zillow/zecon', 'F3')!
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ topics: [TOPIC], nextPageToken: 'next' }))
      .mockResolvedValueOnce(Response.json({ topics: [TOPIC, { ...TOPIC, id: 4, url: '/datasets/zillow/zecon/discussion/4' }] }))
    const items = await KAGGLE.readFixed?.(url, request)
    expect(items?.map(item => item.id)).toEqual(['156180', '4'])
    const [endpoint, init] = request.mock.calls[1]!
    expect(new Request(endpoint).url).toContain('/ListDatasetTopics')
    expect(await new Request(endpoint, init).json()).toEqual({
      ownerSlug: 'zillow', datasetSlug: 'zecon', sortBy: 'TOPIC_LIST_SORT_BY_RECENT', pageSize: 25, pageToken: 'next',
    })
  })

  it('reads the topic body, replies and subsequent comment pages', async () => {
    const url = KAGGLE.resolve('zillow/zecon/156180', 'F3')!
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ topic: TOPIC }))
      .mockResolvedValueOnce(Response.json({ comments: [{ ...COMMENT, replies: [{ ...COMMENT, id: 10 }] }], nextPageToken: 'next' }))
      .mockResolvedValueOnce(Response.json({ comments: [COMMENT, { ...COMMENT, id: 11 }] }))
    await expect(KAGGLE.readFixed?.(url, request)).resolves.toMatchObject([
      { id: '156180', content: { text: TOPIC.content, format: 'html' } },
      { id: 'comment-1022420', content: { text: COMMENT.content, format: 'html' } },
      { id: 'comment-10' }, { id: 'comment-11' },
    ])
    expect(await new Request(...request.mock.calls[2]!).json()).toEqual({ topicId: 156180, pageSize: 25, pageToken: 'next' })
    expect(KAGGLE.resolve('zillow/../156180', 'F3')).toBeUndefined()
  })

  it('distinguishes a true empty response, a rate limit and an inconsistent topic', async () => {
    const dataset = KAGGLE.resolve('zillow/zecon', 'F3')!
    await expect(KAGGLE.readFixed?.(dataset, async () => Response.json({}))).resolves.toEqual([])
    await expect(KAGGLE.readFixed?.(dataset, async () => Response.json({}, { status: 429 }))).rejects.toThrow('HTTP 429')
    const thread = KAGGLE.resolve('zillow/other/156180', 'F3')!
    await expect(KAGGLE.readFixed?.(thread, async () => Response.json({ topic: TOPIC }))).rejects.toThrow('Invalid Kaggle')
  })

  it('validates the retained topic identity for a native body request', () => {
    const detail = wave4D10NativeDetails.find(route => route.sourceName === 'Kaggle')!
    const item = { id: String(TOPIC.id), title: TOPIC.title, url: 'https://www.kaggle.com' + TOPIC.url }
    expect(detail.resolve(item, 'F3')?.pathname).toMatch(/\/GetTopic$/)
    expect(detail.resolve({ ...item, url: 'https://other.example' + TOPIC.url }, 'F3')).toBeUndefined()
    expect(detail.postJson?.(item)).toBe('{"id":156180}')
    expect(detail.parse(JSON.stringify({ topic: TOPIC }), item)).toEqual({ text: TOPIC.content, format: 'html' })
  })
})

describe('Native developer queries', () => {
  it('passes text only as a query and rejects repository links on a different host', () => {
    const github = wave4D10NativeSearch.find(route => route.sourceName === 'GitHub')!
    const url = github.resolve('tree & limit=9')
    expect(url.origin).toBe('https://api.github.com')
    expect(url.searchParams.get('q')).toBe('tree & limit=9')
    const repo = { id: 1, full_name: 'owner/tree', html_url: 'https://github.com/owner/tree', description: 'a project' }
    expect(github.parse(JSON.stringify({ items: [repo, repo] }))).toEqual([
      { id: '1', title: 'owner/tree', url: repo.html_url, summary: 'a project' },
    ])
    expect(() => github.parse(JSON.stringify({ items: [{ ...repo, html_url: 'https://example.com/owner/tree' }] }))).toThrow('Invalid developer')
  })
})

describe('F-Droid downloads', () => {
  it('reads the ordered one-year mirror downloads report used to generate the client cohort', () => {
    const route = wave4D10Routes.find(value => value.sourceName === 'F-Droid')!
    expect(route.url).toBe('https://grote.gitlab.io/fdroid-metrics-distilled/')
    const report = `<p>App statistics showing apps that had at least 50000 downloads within one year since 2026-11-02.</p>
      <h2 id="total-downloads-per-app">Total downloads per app</h2><ol>
      <li><a href="https://f-droid.org/packages/org.fdroid.fdroid">F-Droid</a> 22_641_054 (System)</li>
      <li><a href="https://f-droid.org/packages/app.comaps.fdroid">CoMaps &amp; Navigation</a> 807_265 (Navigation)</li></ol>`
    expect(route.parse?.(report)).toMatchObject([
      { id: 'org.fdroid.fdroid', title: 'F-Droid', url: 'https://f-droid.org/packages/org.fdroid.fdroid/',
        summary: 'F-Droid mirror · #1 · 22,641,054 downloads over one year · 2026-11-02' },
      { id: 'app.comaps.fdroid', title: 'CoMaps & Navigation', url: 'https://f-droid.org/packages/app.comaps.fdroid/' },
    ])
    expect(() => route.parse?.(report.replace('807_265', '25_000_000'))).toThrow('Invalid F-Droid downloads rank')
  })
})
