import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c11.ts'
import { getInputAdapter } from '../../src/input-routes.ts'
import { routes } from '../../src/routes.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)!

describe('c11 public parsers', () => {
  it('keeps Plex trending titles in item order and drops other paths', () => {
    const parse = route('Plex Discover', 'F4').parse!
    const body = [
      'metricsID\\":\\"trending-plex\\"',
      '\\"content\\":[',
      '{\\"id\\":\\"tv.plex.provider.discover-5d77686954c0f0001f30806a\\",\\"link\\":{\\"url\\":\\"/movie/blade\\"},\\"itemIndex\\":1,\\"groupId\\":\\"trending-plex\\",\\"label\\":\\"Blade\\"}',
      '{\\"id\\":\\"tv.plex.provider.discover-60a9318a2d6fc0002dfd4542\\",\\"link\\":{\\"url\\":\\"/show/ghosts-us\\"},\\"itemIndex\\":0,\\"groupId\\":\\"trending-plex\\",\\"label\\":\\" Ghosts (US) \\"}',
      '{\\"id\\":\\"tv.plex.provider.discover-aaaaaaaaaaaaaaaaaaaaaaaa\\",\\"link\\":{\\"url\\":\\"/person/nope\\"},\\"itemIndex\\":2,\\"groupId\\":\\"trending-plex\\",\\"label\\":\\"Nope\\"}',
      '{\\"id\\":\\"tv.plex.provider.discover-5d77686954c0f0001f30806a\\",\\"link\\":{\\"url\\":\\"/movie/blade\\"},\\"itemIndex\\":3,\\"groupId\\":\\"trending-plex\\",\\"label\\":\\"Dup\\"}',
      ']',
    ].join('')
    expect(parse(body)).toEqual([
      { id: '60a9318a2d6fc0002dfd4542', title: 'Ghosts (US)', url: 'https://watch.plex.tv/show/ghosts-us' },
      { id: '5d77686954c0f0001f30806a', title: 'Blade', url: 'https://watch.plex.tv/movie/blade' },
    ])
    expect(() => parse('<html></html>')).toThrow('Invalid Plex trending list')
    expect(route('Plex Discover', 'F4').url).not.toContain('rsshub.app')
  })

  it('keeps the Hatena weekly ranking and its entry date', () => {
    const parse = route('Hatena Blog', 'F4').parse!
    const page = [
      '<h1>週間人気記事ランキング</h1><div class="ranking-entry-list">',
      '<a class="entry-link" href="https://example.hatenablog.com/entry/2026/10/26/124431"></a>',
      '<h3 id="entry-title-14945776032095455089"> Fish &amp; Chips </h3><div class="blog-name"> 山下 </div>',
      '<a class="entry-link" href="https://tech.every.tv/entry/2026/11/01/090000"></a>',
      '<h3 id="entry-title-14945776032095455089">Dup</h3><div class="blog-name">Other</div>',
      '<a class="entry-link" href="http://insecure.example/entry/2026/01/01/000000"></a>',
      '<h3 id="entry-title-14729835035330945290">Skip</h3><div class="blog-name">X</div>',
      '</div>',
    ].join('')
    expect(parse(page)).toEqual([{
      id: '14945776032095455089',
      title: 'Fish & Chips',
      url: 'https://example.hatenablog.com/entry/2026/10/26/124431',
      publishedAt: '2026-10-26',
      summary: '山下',
    }])
    expect(() => parse('<h1>週間人気記事ランキング</h1>')).toThrow('Invalid Hatena Blog ranking')
    expect(route('Hatena Blog', 'F4').url).toBe('https://hatena.blog/ranking')
  })

  it('reserves We Work Remotely F4 for its ranking and keeps the category feed under F2', () => {
    expect(routes.find(row => row.sourceName === 'We Work Remotely' && row.flow === 'F4')).toBeUndefined()
    expect(getInputAdapter('We Work Remotely', 'F4')).toBeUndefined()
    expect(getInputAdapter('We Work Remotely', 'F2')?.resolve('remote-design-jobs', 'F2')?.href)
      .toBe('https://weworkremotely.com/categories/remote-design-jobs.rss')
  })
})

describe('c11 inputs', () => {
  it('adds no resource selector', () => {
    expect(inputSources.size).toBe(0)
    expect(publicRoutes.map(item => `${item.sourceName}/${item.flow}`)).toEqual([
      'Plex Discover/F4',
      'Hatena Blog/F4',
    ])
  })
})
