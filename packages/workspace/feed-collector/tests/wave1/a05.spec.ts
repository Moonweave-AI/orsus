import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a05.ts'

const codeberg = publicRoutes.find(route => route.sourceName === 'Codeberg' && route.flow === 'F4')!.parse!
const microblog = publicRoutes.find(route => route.sourceName === 'Micro.blog' && route.flow === 'F4')!.parse!
const pmlr = publicRoutes.find(route => route.sourceName === 'PMLR')!.parse!

describe('a05 public parsers', () => {
  it('reads Codeberg repositories and drops malformed rows', () => {
    const body = JSON.stringify({ ok: true, data: [
      { id: 7, full_name: ' ziglang/zig ', html_url: 'https://codeberg.org/ziglang/zig', updated_at: '2026-11-05T03:59:42+01:00', description: ' Language ' },
      { id: 9, full_name: 'org/name', html_url: 'https://codeberg.org/org/name', updated_at: '', description: '' },
      { id: 14, full_name: 'org/plain', html_url: 'https://codeberg.org/org/plain' },
      { id: 8, full_name: 'missing', html_url: 'http://example.com/missing' },
      { id: 0, full_name: 'zero', html_url: 'https://codeberg.org/zero' },
      { id: 1.5, full_name: 'fraction', html_url: 'https://codeberg.org/fraction' },
      { id: 'bad', full_name: 'org/bad', html_url: 'https://codeberg.org/org/bad' },
      { id: 10, full_name: '  ', html_url: 'https://codeberg.org/blank' },
      { id: 11, full_name: 'org/nourl' },
    ] })
    expect(codeberg(body)).toEqual([
      { id: '7', title: 'ziglang/zig', url: 'https://codeberg.org/ziglang/zig', publishedAt: '2026-11-05T03:59:42+01:00', summary: 'Language' },
      { id: '9', title: 'org/name', url: 'https://codeberg.org/org/name' },
      { id: '14', title: 'org/plain', url: 'https://codeberg.org/org/plain' },
    ])
    expect(() => codeberg('{}')).toThrow('Invalid Codeberg repository search')
    expect(() => codeberg('[]')).toThrow('Invalid Codeberg repository search')
  })

  it('reads Micro.blog text and photo items and drops rows without a post', () => {
    const body = JSON.stringify({ items: [
      { id: '100', title: '  Kept  ', summary: 'ignored', url: 'https://lmika.org/post', date_published: '2026-11-05T04:52:56+00:00', content_html: '<p>Birds</p>' },
      { id: '101', title: ' ', summary: ' From summary ', url: 'https://example.com/summary', date_published: '' },
      { id: '102', summary: '', url: 'https://lmika.org/html', content_html: '<p>Birds &amp; scratches</p>' },
      { id: '200', url: 'https://bsky.app/profile/post', content_html: '<img alt="Green &amp; leaves">' },
      { id: '300', url: 'https://example.com/empty', content_html: '<p> </p>' },
      { id: '400', url: 'http://example.com/insecure', content_html: '<p>No</p>' },
      { id: '', url: 'https://example.com/blank', content_html: '<p>No</p>' },
      { id: 'nourl', content_html: '<p>No</p>' },
      { id: 500, url: 'https://example.com/numeric', content_html: '<p>No</p>' },
    ] })
    expect(microblog(body)).toEqual([
      { id: '100', title: 'Kept', url: 'https://lmika.org/post', publishedAt: '2026-11-05T04:52:56+00:00' },
      { id: '101', title: 'From summary', url: 'https://example.com/summary' },
      { id: '102', title: 'Birds & scratches', url: 'https://lmika.org/html' },
      { id: '200', title: 'Green & leaves', url: 'https://bsky.app/profile/post' },
    ])
    expect(() => microblog('{"version":"https://jsonfeed.org/version/1"}')).toThrow('Invalid Micro.blog feed')
  })

  it('lists PMLR volumes newest first and rejects a broken feed', () => {
    const body = '<rss version="2.0"><channel><item><guid>new</guid><title>New</title></item><item></item><item><guid>old</guid><title>Old</title></item></channel></rss>'
    expect(pmlr(body)).toEqual([{ id: 'old', title: 'Old' }, { id: 'new', title: 'New' }])
    expect(() => pmlr('<rss><channel></rss>')).toThrow()
  })
})

describe('a05 input resolvers', () => {
  it('resolves publication, blog, and newsletter ids', () => {
    expect(inputSources.get('Beehiiv')!.resolve('dgo1obpbDr', 'F5')?.href).toBe('https://rss.beehiiv.com/feeds/dgo1obpbDr.xml')
    expect(inputSources.get('Blogger Blogspot')!.resolve('Blogsofnote', 'F5')?.href).toBe('https://blogsofnote.blogspot.com/feeds/posts/default')
    expect(inputSources.get('Buttondown')!.resolve('HillelWayne', 'F5')?.href).toBe('https://buttondown.com/hillelwayne/rss')
    expect(inputSources.get('ScienceDirect')!.resolve('0304-405x', 'F5')?.href).toBe('https://rss.sciencedirect.com/publication/science/0304405X')
  })

  it('resolves sections, timelines, topics, and subject alerts', () => {
    expect(inputSources.get('Hackaday')!.resolve('Arduino-Hacks', 'F3')?.href).toBe('https://hackaday.com/category/arduino-hacks/feed/')
    expect(inputSources.get('Micro.blog')!.resolve('Manton', 'F2')?.href).toBe('https://micro.blog/feeds/manton.xml')
    expect(inputSources.get('Micro.blog')!.resolve('news', 'F5')?.href).toBe('https://news.micro.blog/feed.xml')
    expect(inputSources.get('Codeberg')!.resolve('ZigLang', 'F3')?.href).toBe('https://codeberg.org/api/v1/repos/search?q=ziglang&topic=true&sort=updated&order=desc&limit=20')
    expect(inputSources.get('bioRxiv')!.resolve('Plant Biology', 'F2')?.href).toBe('https://connect.biorxiv.org/biorxiv_xml.php?subject=plant_biology')
  })

  it('rejects other flows and unbounded ids', () => {
    const cases: readonly [string, string][] = [
      ['Beehiiv', 'short'],
      ['Beehiiv', 'dgo1obpbDr/extra'],
      ['Blogger Blogspot', 'bad name'],
      ['Blogger Blogspot', '-blog'],
      ['Buttondown', '../rss'],
      ['Buttondown', 'a-'],
      ['Buttondown', 'a'.repeat(65)],
      ['Hackaday', 'arduino_hacks'],
      ['Hackaday', 'a'.repeat(81)],
      ['Hackaday', 'a/b'],
      ['Micro.blog', 'man.ton'],
      ['Micro.blog', '-manton'],
      ['Codeberg', 'Zig_Lang'],
      ['Codeberg', '-zig'],
      ['ScienceDirect', '0140673'],
      ['ScienceDirect', '01406736X'],
      ['bioRxiv', 'all'],
      ['bioRxiv', 'plant+biology'],
      ['bioRxiv', ''],
    ]
    for (const [name, input] of cases) {
      const adapter = inputSources.get(name)!
      for (const flow of adapter.flows) expect(adapter.resolve(input, flow), `${name}/${flow}/${input}`).toBeUndefined()
    }
    for (const [name, adapter] of inputSources) expect(adapter.resolve('dgo1obpbDr', 'F1'), name).toBeUndefined()
  })
})
