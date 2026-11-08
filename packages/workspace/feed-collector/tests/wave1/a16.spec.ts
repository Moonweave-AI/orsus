import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a16.ts'

function route(sourceName: string, flow: string) {
  const found = publicRoutes.find(entry => entry.sourceName === sourceName && entry.flow === flow)
  if (!found?.parse) throw new Error(`Missing parser ${sourceName} ${flow}`)
  return found.parse
}

const epicOffer = {
  id: 'abcd18dfe32b41cb86332f745c73569c', title: ' VALORANT ', description: ' Tactical shooter ',
  effectiveDate: '2021-11-04T16:30:00.000Z', productSlug: 'valorant/home', catalogNs: [{ pageSlug: 'valorant' }],
}

describe('wave 1 group a16 parsers', () => {
  it('normalizes Epic free games and the most-popular module', () => {
    const free = route('Epic Games Store', 'F1')
    const popular = route('Epic Games Store', 'F4')
    expect(free(JSON.stringify({ data: { Catalog: { searchStore: { elements: [
      epicOffer,
      { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', title: 'Same', description: 'Same', productSlug: 'Bad_Slug', catalogNs: 'no' },
      { id: 'short', title: 'Nope' },
      { title: 'Missing id' },
      { id: 'cccccccccccccccccccccccccccccccc', title: '   ' },
      { id: 'dddddddddddddddddddddddddddddddd', title: 'Slash', productSlug: '/hidden' },
      { id: 'ffffffffffffffffffffffffffffffff', title: 'Plain slug', productSlug: 'plain-game' },
      { id: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', title: 'Mapped', catalogNs: { mappings: ['skip', { pageSlug: 'mapped-game' }] } },
    ] } } } }))).toEqual([
      { id: epicOffer.id, title: 'VALORANT', url: 'https://store.epicgames.com/en-US/p/valorant', publishedAt: epicOffer.effectiveDate, summary: 'Tactical shooter' },
      { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', title: 'Same' },
      { id: 'dddddddddddddddddddddddddddddddd', title: 'Slash' },
      { id: 'ffffffffffffffffffffffffffffffff', title: 'Plain slug', url: 'https://store.epicgames.com/en-US/p/plain-game' },
      { id: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', title: 'Mapped', url: 'https://store.epicgames.com/en-US/p/mapped-game' },
    ])
    expect(popular(JSON.stringify({ data: { Storefront: { storefrontModulesPaginated: { modules: [
      'skip',
      { id: 'most-popular', offers: ['skip', { offer: { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: 'Game', effectiveDate: '' } }] },
    ] } } } }))).toEqual([{ id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: 'Game' }])
    expect(() => free('null')).toThrow('Invalid Epic Games Store catalog')
    expect(() => free('{"data":{"Catalog":{"searchStore":{}}}}')).toThrow('Invalid Epic Games Store catalog')
    expect(() => popular('{"data":{}}')).toThrow('Invalid Epic Games Store layout')
    expect(() => popular('{"data":{"Storefront":{"storefrontModulesPaginated":{"modules":{}}}}}')).toThrow('Invalid Epic Games Store layout')
    expect(() => popular('{"data":{"Storefront":{"storefrontModulesPaginated":{"modules":[{"id":"most-popular"}]}}}}')).toThrow('Invalid Epic Games Store layout')
  })

  it('normalizes Modrinth search hits and selected project versions', async () => {
    const search = route('Modrinth', 'F4')
    expect(search(JSON.stringify({ hits: [
      { project_id: 'P7dR8mSH', slug: 'fabric-api', project_type: 'mod', title: ' Fabric ', description: ' Hooks ', date_modified: '2026-11-05T00:00:00Z' },
      { project_id: 'short', slug: 'fabric-api', project_type: 'mod', title: 'Bad' },
      { project_id: 'AAAAAAAA', slug: 'Bad_Slug', project_type: 'mod', title: 'Bad' },
      { project_id: 'BBBBBBBB', slug: 'ok', project_type: 'datapack', title: 'Bad' },
      { project_id: 'CCCCCCCC', slug: 'ok', project_type: 'shader', title: '   ' },
      { project_id: 'DDDDDDDD', slug: 'ok', title: 'Missing type' },
      { project_id: 'EEEEEEEE' },
      { project_id: 1, slug: 'ok', project_type: 'mod', title: 'Num' },
      { project_id: 'GGGGGGGG', slug: 'ok', project_type: 'mod' },
      'skip',
      { project_id: 'FFFFFFFF', slug: 'plain', project_type: 'plugin', title: 'Plain', description: 'Plain' },
      { project_id: 'HHHHHHHH', slug: 'bare', project_type: 'resourcepack', title: 'Bare', date_modified: '' },
    ] }))).toEqual([
      { id: 'P7dR8mSH', title: 'Fabric', url: 'https://modrinth.com/mod/fabric-api', publishedAt: '2026-11-05T00:00:00Z', summary: 'Hooks' },
      { id: 'FFFFFFFF', title: 'Plain', url: 'https://modrinth.com/plugin/plain' },
      { id: 'HHHHHHHH', title: 'Bare', url: 'https://modrinth.com/resourcepack/bare' },
    ])
    expect(() => search('{}')).toThrow('Invalid Modrinth search')
    const adapter = inputSources.get('Modrinth')!
    expect(adapter.resolve('fabric-api', 'F2')?.href).toBe('https://api.modrinth.com/v2/project/fabric-api/version')
    expect(adapter.resolve('../x', 'F2')).toBeUndefined()
    expect(adapter.resolve('fabric-api', 'F4')).toBeUndefined()
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify([
        { id: 'g6ju16VJ', project_id: 'AANobbMI', name: ' Sodium ', date_published: '2026-10-15T00:00:00Z' },
        { id: 'hhhhhhhh', project_id: 'AANobbMI', name: '   ', version_number: '1.0.0', date_published: '' },
        { id: 1, project_id: 'AANobbMI', name: 'Num' },
        { id: 'iiiiiiii', project_id: 'AANobbMI', date_published: '' },
        { id: 'short', project_id: 'AANobbMI', name: 'Bad' },
        { id: 'jjjjjjjj', project_id: 'short', name: 'Bad' },
      ]), { status: 200 }))
      .mockResolvedValueOnce(new Response('no', { status: 503 }))
    expect(await adapter.readFixed!(adapter.resolve('sodium', 'F2')!, fetch)).toEqual([
      { id: 'g6ju16VJ', title: 'Sodium', url: 'https://modrinth.com/project/AANobbMI/version/g6ju16VJ', publishedAt: '2026-10-15T00:00:00Z' },
      { id: 'hhhhhhhh', title: '1.0.0', url: 'https://modrinth.com/project/AANobbMI/version/hhhhhhhh' },
    ])
    await expect(adapter.readFixed!(adapter.resolve('sodium', 'F2')!, fetch)).rejects.toThrow('Modrinth returned HTTP 503')
    fetch.mockResolvedValueOnce(new Response('{}', { status: 200 }))
    await expect(adapter.readFixed!(adapter.resolve('sodium', 'F2')!, fetch)).rejects.toThrow('Invalid Modrinth versions')
  })

  it('normalizes Mastodon trends and Spotify track charts', () => {
    const trends = route('ActivityPub实例', 'F4')
    expect(trends(JSON.stringify([
      { id: '1', sensitive: false, content: '<p>Hello</p>', url: 'https://mastodon.social/users/a/statuses/1', created_at: '2026-11-05T00:00:00.000Z', account: { display_name: ' Ada ' } },
      { id: '2', sensitive: true, spoiler_text: 'Hidden', content: '<p>Secret</p>', uri: 'https://example.com/2', account: { display_name: '' } },
      { id: '3', account: { acct: 'bob' }, url: 'http://user:pass@example.com/3' },
      { id: '5', content: 'Link', url: 'notaurl' },
      { id: '6', content: 'Web', url: 'http://example.com/6' },
      { id: '7', content: 'File', url: 'ftp://example.com/7' },
      { id: '8' },
      { id: '9', spoiler_text: 'Note', content: 'Body text', created_at: '' },
      { id: 'nope', content: 'x' },
      'skip',
    ]))).toEqual([
      { id: '1', title: 'Hello', url: 'https://mastodon.social/users/a/statuses/1', publishedAt: '2026-11-05T00:00:00.000Z' },
      { id: '2', title: 'Hidden', url: 'https://example.com/2' },
      { id: '3', title: 'bob' },
      { id: '5', title: 'Link' },
      { id: '6', title: 'Web', url: 'http://example.com/6' },
      { id: '7', title: 'File' },
      { id: '9', title: 'Note', summary: 'Body text' },
    ])
    expect(() => trends('{}')).toThrow('Invalid Mastodon trends')
    const charts = route('Spotify', 'F4')
    const track = (uri: string, name: string, artists: unknown) => ({ trackMetadata: { trackUri: uri, trackName: name, artists } })
    expect(charts(JSON.stringify({ chartEntryViewResponses: [
      { displayChart: { chartMetadata: { alias: 'REGIONAL_GLOBAL_WEEKLY', entityType: 'ALBUM' } }, entries: [] },
      'skip',
      { displayChart: { chartMetadata: { alias: 'REGIONAL_GLOBAL_WEEKLY', entityType: 'TRACK' } }, entries: [
        track('spotify:track:2sFepQNyl1WjpROruP8bJ0', 'Housewife', [{ name: ' Tate ' }, { name: '' }, 'nope']),
        track('spotify:track:bbbbbbbbbbbbbbbbbbbbbb', 'Solo', null),
        track('spotify:track:short', 'Bad', []),
        track('spotify:track:aaaaaaaaaaaaaaaaaaaaaa', '   ', []),
        { trackMetadata: { trackName: 'Missing' } },
        { trackMetadata: {} },
        {},
      ] },
    ] }))).toEqual([
      { id: '2sFepQNyl1WjpROruP8bJ0', title: 'Housewife', url: 'https://open.spotify.com/track/2sFepQNyl1WjpROruP8bJ0', summary: 'Tate' },
      { id: 'bbbbbbbbbbbbbbbbbbbbbb', title: 'Solo', url: 'https://open.spotify.com/track/bbbbbbbbbbbbbbbbbbbbbb' },
    ])
    expect(() => charts('{}')).toThrow('Invalid Spotify charts')
    expect(() => charts('{"chartEntryViewResponses":[{"displayChart":{"chartMetadata":{"alias":"OTHER","entityType":"TRACK"}}}]}')).toThrow('Invalid Spotify charts')
    expect(() => charts('{"chartEntryViewResponses":[{"displayChart":{"chartMetadata":{"alias":"REGIONAL_GLOBAL_WEEKLY","entityType":"TRACK"}}}]}')).toThrow('Invalid Spotify charts')
  })

  it('normalizes Nexus mod rankings and news', () => {
    const mods = route('Nexus Mods', 'F4')
    const news = route('Nexus Mods', 'F3')
    expect(mods(JSON.stringify({ data: { mods: { nodes: [
      { uid: '731', modId: 97490, name: 'SkyUI', summary: ' Interface ', updatedAt: '2026-11-05T00:00:00Z', adultContent: false, status: 'published', game: { domainName: 'skyrimspecialedition' } },
      { uid: '', modId: 2, name: 'Fallback', summary: '   ', adultContent: false, status: 'published', game: { domainName: 'fallout4' } },
      { uid: '10', modId: 11, name: 'Dated empty', adultContent: false, status: 'published', game: { domainName: 'skyrim' }, updatedAt: '' },
      { uid: '1', modId: 9, name: 'No game', status: 'published' },
      { uid: '9', modId: 3, name: 'Adult', adultContent: true, status: 'published', game: { domainName: 'skyrim' } },
      { uid: '8', modId: 4, name: 'Hidden', adultContent: false, status: 'hidden', game: { domainName: 'skyrim' } },
      { uid: '7', modId: 0, name: 'Zero', adultContent: false, status: 'published', game: { domainName: 'skyrim' } },
      { uid: '6', modId: 5, name: 'Bad domain', adultContent: false, status: 'published', game: { domainName: 'Bad' } },
      { uid: '5', modId: 6, name: '   ', adultContent: false, status: 'published', game: { domainName: 'skyrim' } },
      { uid: '4', modId: 1.5, name: 'Float', status: 'published', game: { domainName: 'skyrim' } },
    ] } } }))).toEqual([
      { id: '731', title: 'SkyUI', url: 'https://www.nexusmods.com/skyrimspecialedition/mods/97490', publishedAt: '2026-11-05T00:00:00Z', summary: 'Interface' },
      { id: 'fallout4:2', title: 'Fallback', url: 'https://www.nexusmods.com/fallout4/mods/2' },
      { id: '10', title: 'Dated empty', url: 'https://www.nexusmods.com/skyrim/mods/11' },
    ])
    expect(news(JSON.stringify({ data: { news: { nodes: [
      { id: '15654', title: 'Policy', summary: 'Details', date: '2026-11-03T14:25:39+00:00', sourceUrl: 'https://www.nexusmods.com/news/15654' },
      { id: '2', title: 'Plain', summary: 'Plain', sourceUrl: 'http://user:pass@example.com/x', date: '' },
      { id: 'nope', title: 'Bad' },
      { id: '3', title: '   ' },
    ] } } }))).toEqual([
      { id: '15654', title: 'Policy', url: 'https://www.nexusmods.com/news/15654', publishedAt: '2026-11-03T14:25:39+00:00', summary: 'Details' },
      { id: '2', title: 'Plain' },
    ])
    expect(() => mods('{}')).toThrow('Invalid Nexus Mods mods')
    expect(() => news('{"data":{"news":{}}}')).toThrow('Invalid Nexus Mods news')
  })
})

describe('wave 1 group a16 resource selection', () => {
  it('accepts bounded public ids and rejects other flows', () => {
    const behance = inputSources.get('Behance')!
    expect(behance.resolve('mishapetrick', 'F5')?.href).toBe('https://www.behance.net/feeds/user?username=mishapetrick')
    expect(behance.resolve('bad/name', 'F5')).toBeUndefined()
    expect(behance.resolve('mishapetrick', 'F1')).toBeUndefined()
    const deviant = inputSources.get('DeviantArt')!
    expect(deviant.resolve('loish', 'F5')?.searchParams.get('q')).toBe('by:loish')
    expect(deviant.resolve('loish', 'F5')?.origin).toBe('https://backend.deviantart.com')
    expect(deviant.resolve('has space', 'F5')).toBeUndefined()
    expect(deviant.resolve('loish', 'F4')).toBeUndefined()
    const mal = inputSources.get('MyAnimeList')!
    expect(mal.resolve('Xinil', 'F2')?.searchParams.get('type')).toBe('rw')
    expect(mal.resolve('Xinil', 'F6')?.searchParams.get('type')).toBe('rwe')
    expect(mal.resolve('a', 'F2')).toBeUndefined()
    expect(mal.resolve('Xinil', 'F5')).toBeUndefined()
    const soundcloud = inputSources.get('SoundCloud')!
    expect(soundcloud.resolve('2', 'F5')?.href).toBe('https://feeds.soundcloud.com/users/soundcloud:users:2/sounds.rss')
    expect(soundcloud.resolve('0', 'F5')).toBeUndefined()
    expect(soundcloud.resolve('2', 'F4')).toBeUndefined()
  })
})
