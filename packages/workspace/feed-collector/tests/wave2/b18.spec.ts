import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b18.ts'

function parser(sourceName: string, flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5') {
  const parse = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parse) throw new Error(`Missing parser: ${sourceName}/${flow}`)
  return parse
}

function snapDocument(stories: readonly Record<string, unknown>[]): string {
  const state: Record<string, unknown> = {
    ROOT_QUERY: { 'discoverFeed({"country":"US"})': { stories: stories.map(story => ({ __ref: `Story:${String(story.id)}` })) } },
  }
  for (const story of stories) state[`Story:${String(story.id)}`] = story
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialApollo: { state } } } })}</script>`
}

describe('Snapchat discover', () => {
  const parse = parser('Snapchat', 'F1')
  const seconds = new Date(1793790264 * 1000).toISOString()
  const milliseconds = new Date(1793824797000).toISOString()

  it('keeps public profiles and drops rows without a username', () => {
    expect(parse(snapDocument([
      { id: 'viralcentershow', title: null, publishedTimeInSec: 1793790264, creator: { username: 'viralcentershow', title: ' Viral Center ' } },
      { id: 'foodhub', title: ' Turkraken ', publishedTimeInSec: 1793824797000, creator: { username: 'foodhub', title: 'Hub' } },
      { id: '../x', title: 'Bad', creator: { username: 'okname', title: 'Bad' } },
      { id: 'spaced', title: 'Show', creator: { username: 'bad name', title: 'Show' } },
      { id: 'blank', title: '   ', creator: { username: 'blankname', title: '   ' } },
      { id: 'missing' },
    ]))).toEqual([
      { id: 'viralcentershow', title: 'Viral Center', url: 'https://www.snapchat.com/@viralcentershow', publishedAt: seconds },
      { id: 'foodhub', title: 'Turkraken', url: 'https://www.snapchat.com/@foodhub', publishedAt: milliseconds },
    ])
  })

  it('rejects a document that is not Discover', () => {
    expect(() => parse('<html></html>')).toThrow('Invalid Snapchat discover')
    expect(() => parse('<script id="__NEXT_DATA__" type="application/json">[]</script>')).toThrow('Invalid Snapchat discover')
    expect(() => parse('<script id="__NEXT_DATA__" type="application/json">{"props":{}}</script>')).toThrow('Invalid Snapchat discover')
    expect(() => parse(snapDocument([]).replace('discoverFeed', 'otherFeed'))).toThrow('Invalid Snapchat discover')
  })
})

describe('Blind lists', () => {
  const posts = parser('Blind', 'F4')
  const channels = parser('Blind', 'F3')

  it('reads posts and channels and drops blank rows', () => {
    const postBody = [
      '<div data-testid="article-preview-card"></div>',
      '<a href="/post/hello-world-post-aaaa1111"><span class="sr-only">Hello &amp; Co</span></a>',
      '<a href="/post/hello-world-post-aaaa1111"><span class="sr-only">Duplicate</span></a>',
      '<a href="/post/blank-title-post-bbbb2222"><span class="sr-only">   </span></a>',
    ].join('')
    expect(posts(postBody)).toEqual([
      { id: 'hello-world-post-aaaa1111', title: 'Hello & Co', url: 'https://www.teamblind.com/post/hello-world-post-aaaa1111' },
    ])
    expect(parser('Blind', 'F5')(postBody)).toEqual(posts(postBody))
    const channelBody = [
      '<a href="/channels/new-york"><div data-testid="side-nav-channel"><span class="block overflow-hidden text-ellipsis whitespace-nowrap">New York</span></div></a>',
      '<a href="/channels/new-york"><div data-testid="side-nav-channel"><span class="block overflow-hidden text-ellipsis whitespace-nowrap">Again</span></div></a>',
      '<a href="/channels/empty-name"><div data-testid="side-nav-channel"><span class="block overflow-hidden text-ellipsis whitespace-nowrap">  </span></div></a>',
    ].join('')
    expect(channels(channelBody)).toEqual([
      { id: 'new-york', title: 'New York', url: 'https://www.teamblind.com/channels/new-york' },
    ])
  })

  it('rejects a page that is not the post or channel list', () => {
    expect(() => posts('<html></html>')).toThrow('Invalid Blind posts')
    expect(() => channels('<html></html>')).toThrow('Invalid Blind channels')
  })

  it('reads the shared directory from the homepage or one chosen channel from its own page', async () => {
    expect(publicRoutes.find(route => route.sourceName === 'Blind' && route.flow === 'F3')?.url).toBe('https://www.teamblind.com/')
    const channel = inputSources.get('Blind')!
    const url = channel.resolve('dallas', 'F3')!
    expect(channel.resolve('https://www.teamblind.com/channels/dallas', 'F3')?.href).toBe(url.href)
    expect(channel.resolve('https://elsewhere.example/channels/dallas', 'F3')).toBeUndefined()
    expect(channel.resolve('https://www.teamblind.com/channels/dallas?sort=id', 'F3')).toBeUndefined()
    const post = '<div data-testid="article-preview-card"><a href="/post/hello-dallas-post-aaaa1111"><span class="sr-only">Hello Dallas</span></a></div>'
    const body = `<link rel="canonical" href="${url.href}"><h1 data-testid="channel-top-card-name">Dallas</h1>${post}`
    await expect(channel.readFixed!(url, async () => new Response(body))).resolves.toEqual([
      { id: 'hello-dallas-post-aaaa1111', title: 'Hello Dallas', url: 'https://www.teamblind.com/post/hello-dallas-post-aaaa1111' },
    ])
    await expect(channel.readFixed!(url, async () => new Response(body.replace('/channels/dallas', '/channels/miami'))))
      .rejects.toThrow('Invalid Blind channel')
  })
})

describe('Fantia posts', () => {
  const ranking = parser('Fantia', 'F4')
  const fanclub = inputSources.get('Fantia')

  it('reads public ranking posts and the updates of a selected fanclub', async () => {
    const body = JSON.stringify({ posts: [
      { id: 12, title: ' Hello ', posted_at: 'Tue, 03 Nov 2026 17:14:30 +0900' },
      { id: 0, title: 'Zero' },
      { id: 13, title: '   ' },
      { id: 'nope', title: 'Bad' },
      null,
    ] })
    const expected = [{ id: '12', title: 'Hello', url: 'https://fantia.jp/posts/12', publishedAt: 'Tue, 03 Nov 2026 17:14:30 +0900' }]
    expect(ranking(body)).toEqual(expected)
    const url = fanclub?.resolve('559451', 'F5')
    if (!url || !fanclub?.readFixed) throw new Error('Missing Fantia fanclub reader')
    const result = await fanclub.readFixed(url, async () => Response.json({ fanclub: { id: 559451, recent_posts: [
      { id: 4313737, title: 'Public post', posted_at: 'soon', is_publish_open: true },
      { id: 4313738, title: 'Restricted post', is_publish_open: false },
      { id: 1, title: ' ' },
    ] } }))
    expect(result).toEqual([{ id: '4313737', title: 'Public post', url: 'https://fantia.jp/posts/4313737' }])
  })

  it('resolves a fanclub id and rejects an unrelated response', async () => {
    expect(fanclub?.resolve('559451', 'F2')?.href).toBe('https://fantia.jp/api/v1/fanclubs/559451')
    expect(fanclub?.resolve('0', 'F2')).toBeUndefined()
    expect(fanclub?.resolve('559451', 'F5')?.href).toBe('https://fantia.jp/api/v1/fanclubs/559451')
    expect(fanclub?.resolve('abc', 'F2')).toBeUndefined()
    expect(() => ranking('not json')).toThrow('Invalid Fantia ranking')
    expect(() => ranking('{}')).toThrow('Invalid Fantia ranking')
    expect(() => ranking('{"posts":{}}')).toThrow('Invalid Fantia ranking')
    const url = fanclub?.resolve('559451', 'F5')
    if (!url || !fanclub?.readFixed) throw new Error('Missing Fantia fanclub reader')
    await expect(fanclub.readFixed(url, async () => Response.json({ fanclub: { id: 112, recent_posts: [] } }))).rejects.toThrow('Invalid Fantia fanclub')
  })
})

describe('OKX announcements', () => {
  const discovery = parser('OKX Feed', 'F1')
  const listings = parser('OKX Feed', 'F4')
  const updates = parser('OKX Feed', 'F5')
  const publishedAt = new Date(1790942700000).toISOString()

  it('keeps OKX articles and drops other rows', () => {
    const body = JSON.stringify({ code: '0', data: [{ details: [
      { title: ' List ', url: 'https://www.okx.com/en-us/help/list', pTime: '1790942700000' },
      { title: 'Off', url: 'https://evil.test/a' },
      { title: '   ', url: 'https://www.okx.com/blank' },
      { title: 'Secret', url: 'https://user:pw@www.okx.com/secret' },
      null,
    ] }] })
    const expected = [{ id: 'https://www.okx.com/en-us/help/list', title: 'List', url: 'https://www.okx.com/en-us/help/list', publishedAt }]
    expect(discovery(body)).toEqual(expected)
    expect(listings(body)).toEqual(expected)
    expect(updates(body)).toEqual(expected)
  })

  it('rejects a document that is not an announcement page', () => {
    expect(() => discovery('not json')).toThrow('Invalid OKX announcements')
    expect(() => discovery('{"code":"1","data":[]}')).toThrow('Invalid OKX announcements')
    expect(() => listings('{"code":"0","data":[{}]}')).toThrow('Invalid OKX listings')
    expect(() => updates('{"code":"0"}')).toThrow('Invalid OKX trading updates')
  })
})

describe('HackerOne disclosures', () => {
  const programs = parser('HackerOne公开披露', 'F3')
  const ranking = parser('HackerOne公开披露', 'F4')
  const latest = parser('HackerOne公开披露', 'F5')

  it('reads programs and disclosed reports', () => {
    expect(programs(JSON.stringify({ data: { teams: { edges: [
      { node: { handle: 'smartsheet_vdp', name: ' Smartsheet ', url: 'https://hackerone.com/smartsheet_vdp' } },
      { node: { handle: 'Bad', name: 'Upper', url: 'https://hackerone.com/Bad' } },
      { node: { handle: 'xp_inc', name: 'XP', url: 'https://hackerone.com/other' } },
      { node: null },
    ] } } }))).toEqual([
      { id: 'smartsheet_vdp', title: 'Smartsheet', url: 'https://hackerone.com/smartsheet_vdp' },
    ])
    const reports = JSON.stringify({ data: [
      { id: 3896617, attributes: { title: ' TLS ', url: 'https://hackerone.com/reports/3896617', disclosed_at: '2026-11-04T17:31:54.631Z' } },
      { id: 2, attributes: { title: 'Mismatch', url: 'https://hackerone.com/reports/3' } },
      { id: 4, attributes: { title: '   ', url: 'https://hackerone.com/reports/4' } },
      { id: 5, attributes: { title: 'Off', url: 'https://evil.test/reports/5' } },
      null,
    ] })
    const expected = [{ id: '3896617', title: 'TLS', url: 'https://hackerone.com/reports/3896617', publishedAt: '2026-11-04T17:31:54.631Z' }]
    expect(ranking(reports)).toEqual(expected)
    expect(latest(reports)).toEqual(expected)
    expect(publicRoutes.find(route => route.sourceName === 'HackerOne公开披露' && route.flow === 'F3')?.postJson).toContain('launched_at')
    expect(publicRoutes.find(route => route.sourceName === 'HackerOne公开披露' && route.flow === 'F4')?.url).toContain('sort=-votes')
    expect(publicRoutes.find(route => route.sourceName === 'HackerOne公开披露' && route.flow === 'F5')?.url).toContain('latest_disclosable_activity_at')
  })

  it('rejects a document that is not Hacktivity or the program directory', () => {
    expect(() => programs('not json')).toThrow('Invalid HackerOne programs')
    expect(() => programs('{"data":{}}')).toThrow('Invalid HackerOne programs')
    expect(() => ranking('{"data":{}}')).toThrow('Invalid HackerOne ranking')
    expect(() => latest('[]')).toThrow('Invalid HackerOne disclosures')
  })
})

describe('Productboard portal', () => {
  const cards = parser('Productboard公开Roadmap', 'F2')
  const updates = parser('Productboard公开Roadmap', 'F5')
  const cardId = '0243c7ac-f953-4691-8eba-df325bfb7c05'
  const updateId = 'd80e4462-b0be-4300-b2a7-578d9248acda'
  const document = `<script>window.pbData = ${JSON.stringify({
    portalCards: [
      { id: cardId, name: ' Sidebar ', slug: '911-add-sidebar', updatedAt: '2026-10-31T11:39:23.269614+00:00' },
      { id: 'not-a-uuid', name: 'Bad', slug: '1-bad' },
      { id: '11111111-1111-1111-1111-111111111111', name: '   ', slug: '2-blank' },
      { id: '22222222-2222-2222-2222-222222222222', name: 'No slug' },
    ],
    portalCardUpdates: [
      { id: updateId, portalCardId: cardId, createdAt: '2022-04-11T20:04:32.918172+00:00' },
      { id: '33333333-3333-3333-3333-333333333333', portalCardId: 'missing' },
      { id: 'bad', portalCardId: cardId },
    ],
  })};</script>`

  it('reads roadmap cards and their posted updates', () => {
    expect(cards(document)).toEqual([
      { id: cardId, title: 'Sidebar', url: 'https://portal.productboard.com/pb/1-productboard-portal/c/911-add-sidebar', publishedAt: '2026-10-31T11:39:23.269614+00:00' },
    ])
    expect(updates(document)).toEqual([
      { id: updateId, title: 'Sidebar', url: 'https://portal.productboard.com/pb/1-productboard-portal/c/911-add-sidebar', publishedAt: '2022-04-11T20:04:32.918172+00:00' },
    ])
  })

  it('rejects a page that is not the portal bootstrap', () => {
    expect(() => cards('<html></html>')).toThrow('Invalid Productboard roadmap')
    expect(() => cards('window.pbData = {"portalCards":[')).toThrow('Invalid Productboard roadmap')
    expect(() => cards('window.pbData = {"portalCards":{}};')).toThrow('Invalid Productboard roadmap')
    expect(() => updates('window.pbData = {"portalCards":[]};')).toThrow('Invalid Productboard updates')
  })
})
