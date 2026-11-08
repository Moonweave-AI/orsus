import { describe, expect, it } from 'vitest'
import {
  wave5E06DetailRoutes,
  wave5E06Inputs,
  wave5E06Routes,
  wave5E06SearchRoutes,
} from '../../src/platform-batches/wave5/e06.ts'

const BANNED = [
  'lab-announcements.org', 'job-changes.org', 'calendar-search.org',
  'linevoom.line.me', 'api.brunch.co.kr', 'news.daum.net/api/search',
  'api.tistory.com/search', 'search.ameba.jp/api/search', 'www.2chan.net/search',
  't.me/s/search', 'whatsapp.com/channel/search', 'discord.com/api/v10/guilds/search',
  'groups.google.com/api/search', 'groups.io/api/v1/search', 'substack.com/api/v1/publication-search',
  'api.clickup.com', 'wellfound.com/api/search', 'www.angellist.com/api/search',
  'www.meetup.com/api/search', 'jsonfeed.org/search', 'api.github.com/search/releases',
  'rsshub.app',
]

const NOTE_LIST = JSON.stringify({
  data: [{
    status: 'published',
    key: 'nexample01',
    name: 'Example note',
    publish_at: '2026-11-07T05:10:37.000Z',
    user: { urlname: 'example_user' },
  }],
})

const NOTE_DETAIL = JSON.stringify({
  data: { key: 'nexample01', status: 'published', body: '<p>Example note body with enough text.</p>' },
})

const LINE_LIST = '<a class="ltcp-link" href="/tw/v3/article/Ab12Cd"><span>Example LINE headline</span></a>'

const LINE_ARTICLE = '<link rel="canonical" href="https://today.line.me/tw/v3/article/Ab12Cd"><article class="entityBodyModule"><p>Example LINE article paragraph with enough text.</p></article>'

const NAVER_LIST = '<a href="https://n.news.naver.com/article/052/0002429588?ntype=RANKING" class="list_title">Example ranking headline</a>'

const NAVER_ARTICLE = '<meta property="og:url" content="https://n.news.naver.com/article/052/0002429588"><article id="dic_area">Example article body that is long enough to count as the Naver News text.</article>'

const MIXCLOUD = JSON.stringify({
  data: [{
    key: '/example/mix/',
    name: 'Example mix',
    url: 'https://www.mixcloud.com/example/mix/',
    created_time: '2022-07-23T02:08:14Z',
  }],
})

const ITCH = '<a class="title game_link" href="https://example-studio.itch.io/puzzle">Example game</a><div class="game_text">Short summary</div>'
const ITCH_HREF_FIRST = '<div class="game_title"><a href="https://example-studio.itch.io/puzzle" class="title game_link">Example game</a></div><div class="game_text">Short summary</div>'

const HATENA = '<h3 class="centerarticle-entry-title"><a href="https://example.com/posts/1"><img alt="">Example bookmark</a></h3>'

const HATENA_ENTRY = '<link rel="canonical" href="https://b.hatena.ne.jp/entry/s/example.com/posts/1"><meta property="og:description" content="Example bookmark summary"><a href="https://example.com/posts/1">source</a>'

const ITUNES = JSON.stringify({
  resultCount: 1,
  results: [{
    collectionId: 121493675,
    collectionName: 'Example podcast',
    collectionViewUrl: 'https://podcasts.apple.com/us/podcast/example/id121493675',
    releaseDate: '2024-01-01T00:00:00Z',
  }],
})

const GAMEJOLT = JSON.stringify({
  payload: { games: [{ id: 621285, status: 1, title: 'Example game', slug: 'puzzle_game', published_on: 1622426048822 }] },
})

const FIVECH = '<a class="list_line_link" href="//lavender.5ch.io/test/read.cgi/newsplus/1794027728"><div class="list_line_link_title">Example thread</div></a>'

const MEETUP = '<script type="application/ld+json">[{"@type":"Event","name":"Example meetup","url":"https://www.meetup.com/example-group/events/316949988/","description":"Example description","startDate":"2026-11-08T18:00:00Z"}]</script>'

const CVE = JSON.stringify({
  vulnerabilities: [{
    cve: {
      id: 'CVE-1999-0428',
      published: '1999-01-01T00:00:00.000',
      descriptions: [{ lang: 'en', value: 'Example vulnerability description' }],
    },
  }],
})

function route(sourceName: string) {
  const found = wave5E06Routes.find(entry => entry.sourceName === sourceName)
  if (!found?.parse) throw new Error(`Missing ${sourceName} route`)
  return found
}

function search(sourceName: string) {
  const found = wave5E06SearchRoutes.find(entry => entry.sourceName === sourceName)
  if (!found) throw new Error(`Missing ${sourceName} search`)
  return found
}

function detail(sourceName: string) {
  const found = wave5E06DetailRoutes.find(entry => entry.sourceName === sourceName)
  if (!found) throw new Error(`Missing ${sourceName} detail`)
  return found
}

describe('wave 5 e06', () => {
  it('keeps only verified routes and does not repeat a source flow', () => {
    expect(wave5E06Inputs).toEqual([])
    expect(wave5E06Routes.map(entry => `${entry.sourceName}/${entry.flow}`)).toEqual([
      'note.com/F1', 'LINE TODAY/F1', 'Naver News/F4',
    ])
    expect(wave5E06SearchRoutes.map(entry => `${entry.sourceName}/${entry.flow}`)).toEqual([
      'Mixcloud/F4', 'itch.io/F4', 'Hatena Bookmark/F4', 'Podcast通用RSS/F5',
      'Game Jolt/F4', '5ch/F4', 'Meetup/F4', '安全通告CVE/F4',
    ])
    expect(wave5E06DetailRoutes.map(entry => entry.sourceName)).toEqual([
      'note.com', 'LINE TODAY', 'Naver News', 'Hatena Bookmark', '安全通告CVE',
    ])
    const addresses = [
      ...wave5E06Routes.map(entry => entry.url),
      ...wave5E06SearchRoutes.map(entry => entry.resolve('example').href),
      ...wave5E06DetailRoutes.map(entry => entry.resolve({
        id: 'CVE-1999-0428', title: 'Example', url: 'https://nvd.nist.gov/vuln/detail/CVE-1999-0428',
      }, 'F4')?.href ?? ''),
    ]
    expect(addresses.some(address => BANNED.some(banned => address.includes(banned)))).toBe(false)
  })

  it('parses the note, LINE TODAY, and Naver reads', () => {
    expect(route('note.com').parse?.(NOTE_LIST)).toEqual([{
      id: 'nexample01',
      title: 'Example note',
      url: 'https://note.com/example_user/n/nexample01',
      publishedAt: '2026-11-07T05:10:37.000Z',
    }])
    expect(route('LINE TODAY').parse?.(LINE_LIST)).toEqual([{
      id: 'Ab12Cd',
      title: 'Example LINE headline',
      url: 'https://today.line.me/tw/v3/article/Ab12Cd',
    }])
    expect(route('Naver News').parse?.(NAVER_LIST)).toEqual([{
      id: '052:0002429588',
      title: 'Example ranking headline',
      url: 'https://n.news.naver.com/article/052/0002429588',
    }])
    expect(() => route('note.com').parse?.('{}')).toThrow('Invalid note.com recommendations')
    expect(() => route('LINE TODAY').parse?.('<html></html>')).toThrow('Invalid LINE TODAY recommendations')
  })

  it('resolves verified search URLs and parses their fixtures', () => {
    expect(search('Mixcloud').resolve('jazz').href).toBe('https://api.mixcloud.com/search/?q=jazz&type=cloudcast&limit=20')
    expect(search('itch.io').resolve('puzzle').href).toBe('https://itch.io/search?q=puzzle')
    expect(search('Hatena Bookmark').resolve('typescript').href).toBe('https://b.hatena.ne.jp/q/typescript?target=text')
    expect(search('Podcast通用RSS').resolve('npr').href).toBe('https://itunes.apple.com/search?term=npr&entity=podcast&limit=20')
    expect(search('Game Jolt').resolve('puzzle').href).toBe('https://gamejolt.com/site-api/web/search/games?q=puzzle')
    expect(search('5ch').resolve('news').href).toBe('https://find.5ch.io/search?q=news')
    expect(search('Meetup').resolve('python').href).toBe('https://www.meetup.com/find/?source=EVENTS&location=us--ny--New+York&keywords=python')
    expect(search('安全通告CVE').resolve('openssl').href).toBe('https://services.nvd.nist.gov/rest/json/cves/2.0?keywordSearch=openssl&resultsPerPage=20')
    expect(() => search('Mixcloud').resolve('  ')).toThrow('Invalid Mixcloud search query')

    expect(search('Mixcloud').parse(MIXCLOUD)[0]).toMatchObject({ id: '/example/mix/', title: 'Example mix' })
    expect(search('itch.io').parse(ITCH)[0]).toMatchObject({ title: 'Example game', summary: 'Short summary' })
    expect(search('itch.io').parse(ITCH_HREF_FIRST)[0]).toMatchObject({ title: 'Example game', url: 'https://example-studio.itch.io/puzzle', summary: 'Short summary' })
    expect(search('Hatena Bookmark').parse(HATENA)[0]).toMatchObject({ title: 'Example bookmark', url: 'https://example.com/posts/1' })
    expect(search('Podcast通用RSS').parse(ITUNES)[0]).toMatchObject({ id: '121493675', title: 'Example podcast' })
    expect(search('Game Jolt').parse(GAMEJOLT)[0]).toMatchObject({ id: '621285', url: 'https://gamejolt.com/games/puzzle_game/621285' })
    expect(search('5ch').parse(FIVECH)[0]).toMatchObject({ id: 'newsplus:1794027728', title: 'Example thread' })
    expect(search('Meetup').parse(MEETUP)[0]).toMatchObject({ id: '316949988', title: 'Example meetup' })
    expect(search('安全通告CVE').parse(CVE)[0]).toMatchObject({ id: 'CVE-1999-0428', url: 'https://nvd.nist.gov/vuln/detail/CVE-1999-0428' })
  })

  it('reads retained item bodies and rejects a mismatched identity', () => {
    const note = detail('note.com')
    const noteItem = { id: 'nexample01', title: 'Example note', url: 'https://note.com/example_user/n/nexample01' }
    expect(note.resolve(noteItem, 'F1')?.href).toBe('https://note.com/api/v3/notes/nexample01')
    expect(note.parse(NOTE_DETAIL, noteItem)).toEqual({ text: '<p>Example note body with enough text.</p>', format: 'html' })
    expect(note.parse(NOTE_DETAIL, { ...noteItem, id: 'notherkey' })).toBeUndefined()

    const line = detail('LINE TODAY')
    const lineItem = { id: 'Ab12Cd', title: 'Example LINE headline', url: 'https://today.line.me/tw/v3/article/Ab12Cd' }
    expect(line.resolve(lineItem, 'F1')?.href).toBe(lineItem.url)
    expect(line.parse(LINE_ARTICLE, lineItem)?.text).toContain('Example LINE article paragraph')
    expect(line.resolve({ id: '1', title: 'Example' }, 'F1')).toBeUndefined()

    const naver = detail('Naver News')
    const naverItem = { id: '052:0002429588', title: 'Example ranking headline', url: 'https://n.news.naver.com/article/052/0002429588?ntype=RANKING' }
    expect(naver.resolve(naverItem, 'F4')?.href).toBe('https://n.news.naver.com/article/052/0002429588')
    expect(naver.parse(NAVER_ARTICLE, { ...naverItem, url: 'https://n.news.naver.com/article/052/0002429588' })?.text).toContain('Example article body')

    const hatena = detail('Hatena Bookmark')
    const hatenaItem = { id: 'example.com/posts/1', title: 'Example bookmark', url: 'https://example.com/posts/1' }
    expect(hatena.resolve(hatenaItem, 'F4')?.href).toBe('https://b.hatena.ne.jp/entry/s/example.com/posts/1')
    expect(hatena.parse(HATENA_ENTRY, hatenaItem)).toEqual({ text: 'Example bookmark summary', format: 'text' })

    const cve = detail('安全通告CVE')
    const cveItem = { id: 'CVE-1999-0428', title: 'CVE-1999-0428', url: 'https://nvd.nist.gov/vuln/detail/CVE-1999-0428' }
    expect(cve.resolve(cveItem, 'F4')?.href).toBe('https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=CVE-1999-0428')
    expect(cve.parse(CVE, cveItem)).toEqual({ text: 'Example vulnerability description', format: 'text' })
    expect(cve.parse(CVE, { ...cveItem, id: 'CVE-2000-0001' })).toBeUndefined()
  })
})
