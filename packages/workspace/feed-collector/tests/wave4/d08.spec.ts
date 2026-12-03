import { describe, expect, it, vi } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'
import { wave4D08Details, wave4D08Inputs, wave4D08Search } from '../../src/platform-batches/wave4/d08.ts'
import { routes } from '../../src/routes.ts'

it('reads the selected Bluesky custom feed and retains post identities for native detail', async () => {
  const adapter = getInputAdapter('Bluesky', 'F3')!
  const did = 'did:plc:z72i7hdynmk6r22z27h6tvur'
  const key = 'whats-hot'
  const uri = `at://${did}/app.bsky.feed.generator/${key}`
  const url = adapter.resolve('https://bsky.app/profile/bsky.app/feed/whats-hot', 'F3')!
  expect(adapter.resolve(uri, 'F3')?.searchParams.get('feed')).toBe(uri)
  expect(adapter.resolve(`https://bsky.app/profile/${did}/feed/${key}`, 'F3')?.searchParams.get('feed')).toBe(uri)
  expect(adapter.resolve('https://elsewhere.test/profile/bsky.app/feed/whats-hot', 'F3')).toBeUndefined()
  expect(adapter.resolve('https://bsky.app/profile/bsky.app/post/whats-hot', 'F3')).toBeUndefined()
  expect(routes.some(route => route.sourceName === 'Bluesky' && route.flow === 'F3')).toBe(false)
  const post = { uri: `at://${did}/app.bsky.feed.post/3message`, record: { $type: 'app.bsky.feed.post', text: 'A selected feed post' }, author: { handle: 'bsky.app' } }
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ did }))
    .mockResolvedValueOnce(Response.json({ feed: [{ post }, { post }] }))
  const items = await adapter.readFixed!(url, fetcher)
  expect(fetcher.mock.calls.map(([target]) => (typeof target === 'string' ? target : target instanceof URL ? target.href : target.url))).toEqual([
    'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=bsky.app',
    `https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed?${new URLSearchParams({ feed: uri, limit: '20' })}`,
  ])
  expect(items.map(item => item.id)).toEqual([post.uri])
  const detail = wave4D08Details.find(route => route.sourceName === 'Bluesky')!
  expect(detail.resolve(items[0]!, 'F3')?.searchParams.get('uris')).toBe(post.uri)
  expect(detail.parse(JSON.stringify({ posts: [post] }), items[0]!)).toEqual({ text: post.record.text, format: 'text' })
  const catalog = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ feeds: [{ uri }] }))
  await expect(adapter.readFixed!(adapter.resolve(uri, 'F3')!, catalog)).rejects.toThrow('Invalid Bluesky feed')
})

describe('wave 4 social and video inputs', () => {
  it('reads Facebook Watch Popular videos in the native section order', async () => {
    const route = routes.find(value => value.sourceName === 'Facebook Watch' && value.flow === 'F4')!
    expect(route.url).toBe('https://www.facebook.com/watch/')
    const card = (id: string, canonical = `https://www.facebook.com/Page/videos/${id}/`) => ({ node: {
      __typename: 'VideoHomeFeedUnitSectionComponent',
      feed_unit: { __typename: 'Story', attachments: [{ media: {
        __typename: 'Video', id, canonical_uri_with_fallback: canonical, savable_description: { text: `Caption ${id}` },
      } }] },
    } })
    const section = (kind: string, cards: object[]) => ({ node: {
      section_type_name: kind, section_renderer: { __typename: 'VideoHomeWWWLOEHomePaginatedGridSectionRenderer', section: {
        section_type_name: kind, section_header: { message: { text: 'Popular videos' } }, section_components: { edges: cards },
      } },
    } })
    const html = (edges: object[]) => {
      const data = { video_home_www_logged_out_home: { video_home_sections: { edges } } }
      const require = [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
        ['RelayPrefetchedStreamCache', 'next', [], [
          'adp_CometVideoHomeLOEHomeRootQueryRelayPreloader_fixture', { __bbox: { result: { data } } },
        ]],
      ] } }]]]
      return `<script data-sjs type="application/json">${JSON.stringify({ require })}</script>`
    }
    const reels = section('WWW_POPULAR_REELS', [card('1203')])
    const videos = section('WWW_LOE_POPULAR_VIDEOS', [card('1202'), card('1201'), card('1202'), card('1204', 'https://example.com/reel/1204/')])
    const fetcher = vi.fn<typeof fetch>(async () => new Response(html([reels, videos])))
    expect((await route.read!.collect(fetcher)).map(item => [item.id, item.content?.text])).toEqual([
      ['1202', 'Caption 1202'], ['1201', 'Caption 1201'],
    ])
    expect(fetcher).toHaveBeenCalledWith(route.url, { headers: { accept: 'text/html' } })
    await expect(route.read!.collect(async () => new Response(html([reels])))).rejects.toThrow('Missing Facebook Watch Popular videos')
  })

  it('keeps the selected TikTok creator’s live room and visible LIVE Events', async () => {
    const route = wave4D08Inputs.get('TikTok Live')!
    const url = route.resolve('Creator.Name', 'F5')!
    expect(url.href).toBe('https://www.tiktok.com/@creator.name')
    expect(route.resolve('../another', 'F5')).toBeUndefined()
    const roomId = '7704837379474852622'
    const eventId = '7704359702892642334'
    const owner = { id: '10909', uniqueId: 'creator.name', roomId, privateAccount: false, eventList: [
      { id: eventId, title: 'Upcoming program', desc: 'Scheduled program description' },
    ] }
    const script = (id: string, state: object) => new Response(`<script id="${id}">${JSON.stringify(state)}</script>`)
    const profile = () => script('__UNIVERSAL_DATA_FOR_REHYDRATION__', { __DEFAULT_SCOPE__: {
      'webapp.user-detail': { statusCode: 0, userInfo: { user: owner } },
    } })
    const room = (status: number, uniqueId = owner.uniqueId) => script('SIGI_STATE', { LiveRoom: { liveRoomUserInfo: {
      user: { id: owner.id, uniqueId, roomId }, liveRoom: { status, title: 'Current program', startTime: 1_794_322_307 },
    } } })
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => profile()).mockImplementationOnce(async () => room(2))
    const items = await route.readFixed!(url, fetcher)
    expect(fetcher.mock.calls.map(([request]) => (typeof request === 'string' ? request : request instanceof URL ? request.href : request.url))).toEqual([url.href, url.href + '/live'])
    expect(items).toEqual([
      { id: 'room:' + roomId, title: 'Current program', url: url.href + '/live', publishedAt: new Date(1_794_322_307_000).toISOString() },
      { id: 'event:' + eventId, title: 'Upcoming program', url: `https://www.tiktok.com/live/event/${eventId}`,
        content: { text: 'Scheduled program description', format: 'text' } },
    ])
    await expect(route.readFixed!(url, vi.fn<typeof fetch>().mockImplementationOnce(async () => profile())
      .mockImplementationOnce(async () => room(4)))).resolves.toEqual(items.slice(1))
    await expect(route.readFixed!(url, vi.fn<typeof fetch>().mockImplementationOnce(async () => profile())
      .mockImplementationOnce(async () => room(2, 'another')))).rejects.toThrow('TikTok LIVE room identity or status changed')
    owner.roomId = ''
    const offline = vi.fn<typeof fetch>(async () => profile())
    await expect(route.readFixed!(url, offline)).resolves.toEqual(items.slice(1))
    expect(offline).toHaveBeenCalledTimes(1)
    owner.privateAccount = true
    await expect(route.readFixed!(url, offline)).rejects.toThrow('Invalid TikTok LIVE profile')
    await expect(route.readFixed!(url, async () => new Response('<title>Verification</title>')))
      .rejects.toThrow('TikTok LIVE page data unavailable')
  })

  it('reads GETTR author activity in provider order without exposing unrelated auxiliary posts', async () => {
    const route = wave4D08Inputs.get('GETTR')!
    const url = route.resolve('Gettr', 'F5')!
    expect(url.href).toBe('https://api.gettr.com/u/user/gettr/posts?offset=0&max=20&dir=fwd&incl=posts&fp=f_uo')
    expect(route.resolve('gettr/../other', 'F5')).toBeUndefined()
    const activity = (id: string, author: string, action: string) => ({
      receiver_id: 'gettr', action, cdate: 1_770_000_000_000,
      activity: { src_id: 'gettr', pstid: id, tgt_type: 'post', tgt_id: id, uid: author, action },
    })
    const first = activity('p2', 'author', 'shares_pst')
    const result = {
      rc: 'OK', result: {
        data: { _id: 'ufd_gettr', list: [first, activity('p1', 'gettr', 'pub_pst'), first, activity('p4', 'author', 'pub_pst')] },
        aux: { post: {
          p1: { _id: 'p1', uid: 'gettr', txt: 'Author post\nSecond line' },
          p2: { _id: 'p2', uid: 'author', imgs: ['photo.jpg'] },
          p3: { _id: 'p3', uid: 'stranger', txt: 'Unrelated auxiliary record' },
          p4: { _id: 'p4', uid: 'author', txt: 'Wrong author' },
        } },
      },
    }
    const fetcher = vi.fn(async () => Response.json(result))
    const items = await route.readFixed!(url, fetcher)
    expect(items.map(item => item.id)).toEqual(['p2', 'p1'])
    expect(items[0]).toMatchObject({ title: '@author', url: 'https://gettr.com/post/p2' })
    expect(items[1]?.content).toEqual({ text: 'Author post\nSecond line', format: 'text' })
    result.result.data._id = 'ufd_someoneelse'
    await expect(route.readFixed!(url, fetcher)).rejects.toThrow('Invalid GETTR author timeline')
    await expect(route.readFixed!(url, async () => new Response(null, { status: 429 }))).rejects.toThrow('GETTR resource unavailable')
    expect(route.resolve('gettr', 'F2')).toBeUndefined()
  })

  it('offers instance-scoped PeerTube search', () => {
    const route = wave4D08Inputs.get('PeerTube')!
    const url = route.resolve('federation & video', 'F3')!
    expect(route.nativeSearch).toEqual(['F3'])
    expect(url.origin + url.pathname).toBe('https://framatube.org/api/v1/search/videos')
    expect(url.searchParams.get('search')).toBe('federation & video')
    const id = '0900bd2e-7306-4c39-b48b-2d0cd611742e'
    const item = { uuid: id, url: `https://another.instance/videos/watch/${id}`, name: 'Video', description: 'Preview...' }
    const parse = route.parse!
    expect(parse(JSON.stringify({ total: 2, data: [item, { ...item, uuid: 'bad' }] }))).toEqual([
      { id, title: 'Video', url: item.url, summary: 'Preview...' },
    ])
    expect(() => parse('<html>Gateway</html>')).toThrow()
    expect(route.resolve('https://another.instance/c/creator', 'F5')).toBeUndefined()
  })

  it('retains Niconico descriptions from the exact tag search API', () => {
    const route = wave4D08Inputs.get('Niconico')!
    const url = route.resolve('初音ミク', 'F3')!
    expect(route.nativeSearch).toEqual(['F3'])
    expect(url.searchParams.get('targets')).toBe('tagsExact')
    expect(url.searchParams.get('fields')).toContain('description')
    expect(route.parse!(JSON.stringify({ meta: { status: 200 }, data: [
      { contentId: 'sm123', title: 'Video', description: 'Hello<br>World' },
    ] }))).toEqual([{ id: 'sm123', title: 'Video', url: 'https://www.nicovideo.jp/watch/sm123', content: { text: 'Hello<br>World', format: 'html' } }])
  })
})

describe('wave 4 public video and post details', () => {
  it('reads Vimeo and Niconico descriptions for the retained video', () => {
    const vimeo = wave4D08Details.find(route => route.sourceName === 'Vimeo')!
    const video = { id: 'tag:vimeo,2009:clip76979871', title: 'Preview', url: 'https://vimeo.com/channels/staffpicks/76979871' }
    expect(vimeo.resolve(video, 'F5')?.searchParams.get('url')).toBe('https://vimeo.com/76979871')
    expect(vimeo.resolve({ ...video, id: '42' }, 'F5')).toBeUndefined()
    expect(vimeo.resolve({ ...video, url: 'https://example.com/76979871' }, 'F5')).toBeUndefined()
    const vimeoBody = { type: 'video', video_id: 76979871, description: 'Vimeo description' }
    expect(vimeo.parse(JSON.stringify(vimeoBody), video)).toEqual({ text: 'Vimeo description', format: 'text' })
    expect(vimeo.parse(JSON.stringify({ ...vimeoBody, video_id: 42 }), video)).toBeUndefined()

    const nico = wave4D08Details.find(route => route.sourceName === 'Niconico')!
    const clip = { id: 'sm9', title: 'Preview' }
    expect(nico.resolve(clip, 'F3')?.searchParams.get('filters[contentId][0]')).toBe('sm9')
    const nicoBody = { meta: { status: 200 }, data: [{ contentId: 'sm9', description: 'Nico<br>description' }] }
    expect(nico.parse(JSON.stringify(nicoBody), clip)).toEqual({ text: 'Nico<br>description', format: 'html' })
    expect(nico.parse(JSON.stringify(nicoBody), { ...clip, id: 'sm8' })).toBeUndefined()
  })

  it('accepts only public detail records with the retained identity', () => {
    const gettr = wave4D08Details.find(route => route.sourceName === 'GETTR')!
    const gettrItem = { id: 'p453gtzdca3', title: 'Preview' }
    expect(gettr.resolve(gettrItem, 'F5')?.href).toBe('https://api.gettr.com/u/post/p453gtzdca3')
    expect(gettr.resolve({ ...gettrItem, id: '../private' }, 'F5')).toBeUndefined()
    const post = { _id: gettrItem.id, private: false, txt: 'Post text' }
    const gettrResponse = () => JSON.stringify({ rc: 'OK', result: { data: post } })
    expect(gettr.parse(gettrResponse(), gettrItem)).toEqual({ text: 'Post text', format: 'text' })
    post.private = true
    expect(gettr.parse(gettrResponse(), gettrItem)).toBeUndefined()

    const bluesky = wave4D08Details.find(route => route.sourceName === 'Bluesky')!
    const uri = 'at://did:plc:b5ly66nko7iijwy2lktt3ctq/app.bsky.feed.post/3mzlal2hpds2u'
    const blueskyItem = { id: uri, title: 'Preview' }
    expect(bluesky.resolve(blueskyItem, 'F5')?.searchParams.get('uris')).toBe(uri)
    expect(bluesky.resolve({ ...blueskyItem, id: uri + '&limit=99' }, 'F5')).toBeUndefined()
    const posts = [
      { uri: uri + 'a', record: { $type: 'app.bsky.feed.post', text: 'Unrelated' } },
      { uri, record: { $type: 'app.bsky.feed.post', text: 'Matched post' } },
    ]
    expect(bluesky.parse(JSON.stringify({ posts }), blueskyItem)).toEqual({ text: 'Matched post', format: 'text' })
    expect(bluesky.parse(JSON.stringify({ posts: [posts[0]] }), blueskyItem)).toBeUndefined()

    const peertube = wave4D08Details.find(route => route.sourceName === 'PeerTube')!
    const uuid = '0900bd2e-7306-4c39-b48b-2d0cd611742e'
    const video = { id: uuid, title: 'Preview', url: 'https://other.instance/videos/watch/' + uuid }
    expect(peertube.resolve(video, 'F3')?.href).toBe('https://framatube.org/api/v1/videos/' + uuid)
    expect(peertube.parse(JSON.stringify({ uuid, description: 'Full video description' }), video)).toEqual({
      text: 'Full video description', format: 'text',
    })
    expect(peertube.parse(JSON.stringify({ uuid: 'wrong', description: 'Other video' }), video)).toBeUndefined()
  })
})

describe('Bluesky native search', () => {
  it('preserves post identity and body in AppView result order', () => {
    const route = wave4D08Search.find(candidate => candidate.sourceName === 'Bluesky')!
    const url = route.resolve('Bluesky & feeds')
    expect(url.origin + url.pathname).toBe('https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts')
    expect(url.searchParams.get('q')).toBe('Bluesky & feeds')
    const actor = 'did:plc:b5ly66nko7iijwy2lktt3ctq'
    const id = `at://${actor}/app.bsky.feed.post/3mzlal2hpds2u`
    const post = { uri: id, record: { $type: 'app.bsky.feed.post', text: 'First line\nSecond line', createdAt: '2026-04-11T00:00:00Z' } }
    expect(route.parse(JSON.stringify({ posts: [post, post, { ...post, uri: 'at://example.com/invalid' }] }))).toEqual([{
      id, title: 'First line', url: `https://bsky.app/profile/${actor}/post/3mzlal2hpds2u`,
      content: { text: 'First line\nSecond line', format: 'text' }, publishedAt: '2026-04-11T00:00:00Z',
    }])
    expect(() => route.parse('{}')).toThrow('Invalid Bluesky search results')
  })
})

describe('additional public social and video content operations', () => {
  it('uses Odnoklassniki content search and binds details to the retained topic', () => {
    const search = wave4D08Search.find(route => route.sourceName === 'Odnoklassniki')!
    const detail = wave4D08Details.find(route => route.sourceName === 'Odnoklassniki')!
    const query = 'кофе дома'
    expect(search.resolve(query).href).toBe('https://ok.ru/search/content/%D0%BA%D0%BE%D1%84%D0%B5%20%D0%B4%D0%BE%D0%BC%D0%B0')
    const page = '<link rel="canonical" href="https://ok.ru/search/content/coffee-at-home">'
      + `<input class="anonym_content_search_input2" value="${query}">`
    const card = `<div class="anonym_content_search_feed-item"><a class="media_more_a" href="/maker/topic/12345?tracking=1">More</a>
      <div class="media-text_cnt_tx" data-l="ti,12345,t,linkInt">Coffee &amp; bread</div></div>`
    const results = `<div class="anonym_content_search_feeds"><div class="anonym_content_search_feeds-list">${card}${card}</div></div>`
    const items = search.parse(page + results + card.replaceAll('12345', '12346'), query)
    expect(items).toEqual([{ id: '12345', title: 'Coffee & bread', url: 'https://ok.ru/maker/topic/12345', summary: 'Coffee & bread' }])
    expect(() => search.parse(page + results, 'other')).toThrow('Odnoklassniki search did not show the requested query')
    const empty = '<div class="anonym_content_search_feeds"><div class="anonym_content_search_stub2">Нет результатов для вашего запроса</div></div>'
    expect(search.parse(page + empty, query)).toEqual([])

    const [item] = items
    const itemPage = `<link rel="canonical" href="https://ok.ru/group/234/topic/12345">
      <div class="media-text_cnt_tx" data-l="ti,12345,t,text">Unrelated teaser</div>
      <div class="mlr_cnts"><div class="media-text_cnt_tx" data-l="ti,12345,t,text">First<br>Second</div>
      <div class="media-text_cnt_tx" data-l="ti,12346,t,text">Other post</div></div>`
    expect(detail.parse(itemPage, item!)).toEqual({ text: 'First\nSecond', format: 'text' })
    expect(detail.parse(itemPage.replace('/topic/12345', '/topic/12346'), item!)).toBeUndefined()
    expect(detail.resolve({ ...item!, id: '12346' }, 'F3')).toBeUndefined()
    expect(detail.resolve({ ...item!, url: 'https://ok.ru//other.invalid/maker/topic/12345' }, 'F3')).toBeUndefined()
  })

  it('reads only posts attributed to the selected Odnoklassniki group or person', async () => {
    const author = wave4D08Inputs.get('Odnoklassniki')!
    const group = author.resolve('group/234', 'F5')!
    const profile = author.resolve('profile/456', 'F5')!
    expect(group.href).toBe('https://ok.ru/group/234/topics')
    expect(profile.href).toBe('https://ok.ru/profile/456/statuses')
    expect(author.resolve('group/../456', 'F5')).toBeUndefined()
    const groupCard = (by: string, id: string, groupId = '234') => `<div class="groups_post" data-l="topicId,${id},groupId,${groupId}">
      <div class="shortcut-wrap"><a class="o" href="/${by}">By ${by}</a></div>
      <a class="media_more_a" href="/${by}/topic/${id}">Post</a>
      <div class="media-text_cnt_tx" data-l="ti,${id},t,linkInt">Group post</div></div>`
    const groupPage = `<link rel="canonical" href="${group.href}"><a class="compact-profile_a" href="/groupalias">Group</a>
      <div class="group-feed-list">${groupCard('groupalias', '1')}${groupCard('member', '2')}${groupCard('groupalias', '3', '235')}</div>`
    const profileCard = (owner: string, id: string) => `<div class="feed_cnt" data-l="ownerUserId,${owner},topicId,${id}">
      <a class="media-block_ovr" href="/profile/${owner}/statuses/${id}">Post</a>
      <div class="media-text_cnt_tx" data-l="ti,${id},t,linkInt">Profile post</div></div>`
    const profilePage = `<link rel="canonical" href="${profile.href}/all"><div class="user-statuses-list">${profileCard('456', '4')}${profileCard('457', '5')}</div>`
    expect((await author.readFixed!(group, async () => new Response(groupPage))).map(item => item.id)).toEqual(['1'])
    expect((await author.readFixed!(profile, async () => new Response(profilePage))).map(item => item.id)).toEqual(['4'])
    await expect(author.readFixed!(profile, async () => new Response(groupPage))).rejects.toThrow('Odnoklassniki author identity does not match')
  })

  it('reads recent video posts owned by the selected Facebook Page', async () => {
    const author = wave4D08Inputs.get('Facebook Watch')!
    const url = author.resolve('NASA', 'F5')!
    expect(url.href).toBe('https://www.facebook.com/NASA/videos/')
    expect(author.resolve('NASA/../other', 'F5')).toBeUndefined()
    const pageId = '54971236771'
    const video = (id: string, owner: string, href: string) => ({ node: {
      id, owner: { __typename: 'User', delegate_page_id: owner }, canonical_uri_with_fallback: href,
      creation_story: { message: { text: 'Caption' } }, savable_title: { text: 'Video title' }, publish_time: 1793916218,
    } })
    const correct = video('1001', pageId, 'https://www.facebook.com/NASA/videos/a-video/1001/')
    const relay = `<script type="application/json" data-sjs>${JSON.stringify({ require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
      ['RelayPrefetchedStreamCache', 'next', [], ['adp_CometProfilePlusVideosRootQueryRelayPreloader_fixture', { __bbox: { result: { data: {
        id: pageId, latest_videos: { edges: [correct, correct, video('1002', '999', 'https://www.facebook.com/NASA/videos/1002/'),
          video('1003', pageId, 'https://www.facebook.com//reel/1003/')] },
      } } } }]],
    ] } }]]] })}</script>`
    const page = (canonical: string) => new Response(`<link rel="canonical" href="https://www.facebook.com/${canonical}/">${relay}`)
    expect(await author.readFixed!(url, async () => page('NASA'))).toEqual([{
      id: '1001', title: 'Video title', url: 'https://www.facebook.com/NASA/videos/a-video/1001/',
      publishedAt: new Date(1793916218 * 1000).toISOString(), content: { text: 'Caption', format: 'text' },
    }])
    await expect(author.readFixed!(url, async () => page('Other'))).rejects.toThrow('Facebook Page Videos identity does not match')
  })

  it('searches Plex titles and reads the matching title synopsis', () => {
    const search = wave4D08Search.find(candidate => candidate.sourceName === 'Plex Discover')!
    expect(search.resolve('Batman & Robin').href).toBe('https://watch.plex.tv/search?query=Batman+%26+Robin')
    const shell = '<link rel="canonical" href="https://watch.plex.tv/search"><form><input type="search" name="query" value="Batman"></form>'
    const card = (href: string, label: string) => `<li data-testid="searchResult"><a href="${href}" aria-label="${label}"></a></li>`
    const body = shell + `<div hidden id="S:9"><main><ul>${card('/movie/the-dark-knight', 'The Dark Knight')}${card('/person/batman', 'Person')}${card('https://other.invalid/movie/elsewhere', 'Elsewhere')}${card('/movie/the-dark-knight', 'Duplicate')}</ul></main></div>`
    const [title] = search.parse(body, 'Batman')
    expect(search.parse(body)).toEqual([{ id: '/movie/the-dark-knight', title: 'The Dark Knight', url: 'https://watch.plex.tv/movie/the-dark-knight' }])
    expect(search.parse(shell + '<main><span>No results found for &quot;Batman&quot;</span></main>')).toEqual([])
    expect(() => search.parse(body, 'Spider-Man')).toThrow('Missing or mismatched Plex search query')
    expect(() => search.parse(shell + '<main><a href="/movie/batman">Popular Searches</a></main>')).toThrow('Missing Plex search results')
    const detail = wave4D08Details.find(candidate => candidate.sourceName === 'Plex Discover')!
    expect(detail.resolve(title!, 'F5')?.href).toBe(title!.url)
    expect(detail.resolve({ ...title!, id: '/movie/other' }, 'F5')).toBeUndefined()
    const key = '5d7768247e9a3c0020c6a8f3'
    const page = `<link rel="canonical" href="${title!.url}"><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Movie","description":"Full synopsis"}]}</script><script>self.__next_f.push([1, "{\\"key\\":\\"/library/metadata/${key}\\",\\"ratingKey\\":\\"${key}\\",\\"slug\\":\\"the-dark-knight\\"}"])</script>`
    expect(detail.parse(page, title!)).toEqual({ text: 'Full synopsis', format: 'text' })
    expect(detail.parse(page, { ...title!, id: `plex://movie/${key}` })).toEqual({ text: 'Full synopsis', format: 'text' })
    expect(detail.parse(page, { ...title!, id: 'a'.repeat(24) })).toBeUndefined()
    expect(detail.parse(page.replace('the-dark-knight', 'elsewhere'), title!)).toBeUndefined()
  })

  it('collects episode catalogue updates only for the selected Plex show', async () => {
    const route = wave4D08Inputs.get('Plex Discover')!
    const root = 'https://watch.plex.tv'
    const show = '/show/selected'
    const target = route.resolve('selected', 'F5')!
    expect(target.href).toBe(root + show)
    expect(route.resolve('../other', 'F5')).toBeUndefined()
    const link = (path: string, title = 'Card') => `<a href="${path}" aria-label="${title}"></a>`
    const page = (path: string, kind: string, cards: string) => `<link rel="canonical" href="${root}${path}"><div data-id="${kind}" data-testid="${kind}">${cards}</div>`
    const season1 = `${show}/season/1`
    const season2 = `${show}/season/2`
    const season3 = `${show}/season/3`
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(page(show, 'seasons', link(season1) + link(season2) + link(season3) + link('/show/other/season/99'))))
      .mockResolvedValueOnce(new Response(page(season3, 'episodes', link(`${season3}/episode/1`, 'Newest season') + link(`${season3}/episode/2`, 'Newest episode') + link(`${season2}/episode/9`))))
      .mockResolvedValueOnce(new Response(page(season2, 'episodes', link(`${season2}/episode/7`, 'Previous season'))))
    const items = await route.readFixed!(target, fetcher)
    expect(items.map(item => item.title)).toEqual(['Newest episode', 'Newest season', 'Previous season'])
    expect(fetcher.mock.calls.map(([url]) => typeof url === 'string' ? url : url instanceof URL ? url.href : url.url)).toEqual([root + show, root + season3, root + season2])
    const detail = wave4D08Details.find(candidate => candidate.sourceName === 'Plex Discover')!
    const item = items[0]!
    const synopsis = `<link rel="canonical" href="${item.url}"><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"TVEpisode","description":"Episode synopsis"}]}</script>`
    expect(detail.resolve(item, 'F5')?.href).toBe(item.url)
    expect(detail.parse(synopsis, item)).toEqual({ text: 'Episode synopsis', format: 'text' })
    expect(detail.resolve({ ...item, id: `${season2}/episode/1` }, 'F5')).toBeUndefined()
  })

  it('reads the selected Plurk profile’s public original posts', async () => {
    const route = wave4D08Inputs.get('Plurk')!
    const target = route.resolve('Writer', 'F5')!
    expect(target.href).toBe('https://www.plurk.com/writer')
    expect(route.resolve('writer/other', 'F5')).toBeUndefined()
    const post = { owner_id: 42, user_id: 42, plurk_id: 12345, replurker_id: null, plurk_type: 0, limited_to: null,
      content_raw: 'Original post', posted: 'Fri, 06 Nov 2026 03:27:03 GMT', last_edited: 'Fri, 06 Nov 2026 03:27:04 GMT' }
    const posts = [post, { ...post, plurk_id: 12346, user_id: 43 }, { ...post, plurk_id: 12347, replurker_id: 43 },
      { ...post, plurk_id: 12348, limited_to: [43] }, post]
    const page = (nick: string, rows: typeof posts) => `<script>
var GLOBAL={"session_user":null,"page_user":{"id":42,"nick_name":"${nick}","date_of_birth":new Date("Fri, 01 Jan 1904 00:01:01 GMT")}}
</script><script>
PUBLIC_PLURKS = ${JSON.stringify(rows).replace(/("(?:posted|last_edited)":)("[^"]+")/g, '$1new Date($2)')};
</script>`
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(page('Writer', posts)))
      .mockResolvedValueOnce(new Response(page('Writer', [])))
      .mockResolvedValueOnce(new Response(page('SomeoneElse', posts)))
    const items = await route.readFixed!(target, fetcher)
    expect(items).toEqual([{ id: '12345', title: 'Original post', url: 'https://www.plurk.com/p/9ix',
      content: { text: 'Original post', format: 'text' }, publishedAt: '2026-11-06T03:27:03.000Z' }])
    await expect(route.readFixed!(target, fetcher)).resolves.toEqual([])
    await expect(route.readFixed!(target, fetcher)).rejects.toThrow('Plurk profile or public timeline could not be verified')
  })

  it('keeps Plurk public search and detail aligned by post identity', () => {
    const search = wave4D08Search.find(candidate => candidate.sourceName === 'Plurk')!
    expect(search.resolve('cats & dogs').href).toBe('https://www.plurk.com/Search/search2?query=cats+%26+dogs&start_date=&end_date=')
    const post = { plurk_id: 12345, plurk_type: 0, limited_to: null, content_raw: 'First line\nSecond line', posted: 'Fri, 06 Nov 2026 03:27:03 GMT' }
    const [item] = search.parse(JSON.stringify({ plurks: [post, { ...post, plurk_id: 12346, limited_to: [42] }, post] }))
    expect(item).toMatchObject({ id: '12345', title: 'First line', url: 'https://www.plurk.com/p/9ix', publishedAt: '2026-11-06T03:27:03.000Z' })
    expect(search.parse('{"plurks":[]}')).toEqual([])
    const detail = wave4D08Details.find(candidate => candidate.sourceName === 'Plurk')!
    expect(detail.resolve(item!, 'F3')?.href).toBe(item!.url)
    expect(detail.resolve({ ...item!, url: 'https://www.plurk.com/p/9iy' }, 'F3')).toBeUndefined()
    const page = (value: typeof post) => `<meta property="og:url" content="${item!.url}"><script>plurk = ${JSON.stringify(value).replace(/("posted":)("[^"]+")/, '$1new Date($2)')};</script>`
    expect(detail.parse(page(post), item!)).toEqual({ text: post.content_raw, format: 'text' })
    expect(detail.parse(page({ ...post, plurk_id: 12346 }), item!)).toBeUndefined()
    expect(detail.parse(page({ ...post, plurk_type: 1 }), item!)).toBeUndefined()
  })

  it('retains only posts associated with GETTR search activity rows', () => {
    const search = wave4D08Search.find(candidate => candidate.sourceName === 'GETTR')!
    expect(search.resolve('cats').href).toBe('https://api.gettr.com/u/search/v2/post')
    expect(JSON.parse(search.postJson!('cats'))).toEqual({ content: { q: 'cats', offset: 0, max: 20, incl: 'posts' } })
    const post = (id: string) => ({ _id: id, uid: 'author', txt: `Cats and dogs: ${id}`, cdate: 1_770_000_000_000 })
    const activity = (id: string) => ({ activity: { pstid: id, tgt_id: id, tgt_type: 'post', uid: 'author' } })
    const result = { rc: 'OK', result: { data: { _t: 'pstfd', list: [activity('p2'), activity('p1'), activity('p2'), activity('p3'), activity('p4'), activity('p6')] },
      aux: { post: { p1: post('p1'), p2: post('p2'), p3: { ...post('p3'), private: true }, p4: { ...post('p4'), uid: 'other' },
        p5: post('p5'), p6: { ...post('p6'), txt: 'Unrelated fallback' } } } } }
    expect(search.parse(JSON.stringify(result), 'cats').map(item => item.id)).toEqual(['p2', 'p1'])
    expect(search.parse(JSON.stringify(result), 'unmatched')).toEqual([])
    expect(() => search.parse('{"rc":"ERR"}', 'cats')).toThrow('Invalid GETTR post search')
  })

  it('reads the Lemon8 body only from the matching public article loader', () => {
    const route = wave4D08Details.find(candidate => candidate.sourceName === 'Lemon8')!
    const item = { id: '7700586721288749598', title: 'Preview', url: 'https://www.lemon8-app.com/@author/7700586721288749598?region=us' }
    expect(route.resolve(item, 'F5')?.href).toBe(item.url)
    expect(route.resolve({ ...item, id: '7700586721288749597' }, 'F5')).toBeUndefined()
    const path = '/@author/7700586721288749598'
    const data = (canonicalUrl: string) => ({ state: { loaderData: { 'routes/$user_link_name_.$article_id': {
      [`$ArticleDetail+${item.id}`]: { groupId: item.id, author: { linkName: 'author' }, content: '<p>Article</p>', seoBan: 0 },
      $SEOCurrentTraffic: { canonicalUrl },
    } } } })
    const html = (value: string) => `<script type="application/json" data-ttark="__remixContext">${encodeURIComponent(JSON.stringify(data(value)))}</script>`
    expect(route.parse(html(path), item)).toEqual({ text: '<p>Article</p>', format: 'html' })
    expect(route.parse(html(path.replace('author', 'other')), item)).toBeUndefined()
  })

  it('reads Threads post, search, and author data only from the requested Relay module', async () => {
    const relay = (name: string, data: object) => `<script type="application/json" data-sjs>${JSON.stringify({
      require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
        ['RelayPrefetchedStreamCache@c73035b247d18864c8f7ee45c4ae9db1', 'next', [], [`adp_Barcelona${name}QueryRelayPreloader_fixture`, { __bbox: { result: { data } } }]],
      ] } }]]],
    })}</script>`
    const post = { code: 'ABCDEF01234', user: { username: 'author' }, text_post_app_info: { is_reply: false }, caption: { text: 'Original post' } }
    const preview = { ...post, code: 'ABCDEF01235', user: { username: 'other' } }
    const thread = { thread_items: [{ post }, { post: preview }] }
    const search = wave4D08Search.find(candidate => candidate.sourceName === 'Threads')!
    expect(search.resolve('cafe & coffee').href).toBe('https://www.threads.com/search?q=cafe+%26+coffee&serp_type=default')
    const searchData = { searchResults: { edges: [{ node: { thread } }] } }
    const items = search.parse(relay('SearchResults', searchData))
    expect(items.map(item => item.id)).toEqual([post.code])
    expect(() => search.parse(relay('PostPageTarget', searchData))).toThrow('Missing Threads post results')
    const detail = wave4D08Details.find(candidate => candidate.sourceName === 'Threads')!
    expect(detail.resolve(items[0]!, 'F5')?.href).toBe(`https://www.threads.com/@author/post/${post.code}`)
    expect(detail.parse(relay('PostPageTarget', { media: post }), items[0]!)).toEqual({ text: 'Original post', format: 'text' })
    expect(detail.parse(relay('PostPageTarget', { media: preview }), items[0]!)).toBeUndefined()
    const author = wave4D08Inputs.get('Threads')!
    const url = author.resolve('Author', 'F5')!
    const profile = relay('ProfileThreadsTabDirect', { mediaData: { edges: [{ node: thread }] } })
    const page = (canonical: string) => new Response(`<link rel="canonical" href="${canonical}">${profile}`)
    await expect(author.readFixed!(url, async () => page(url.href))).resolves.toEqual(items)
    await expect(author.readFixed!(url, async () => page('https://www.threads.com/@other'))).rejects.toThrow('Threads profile identity does not match')
  })
})

describe('Bilibili International public videos', () => {
  const card = (id: string) => `<a class="bstar-video-card__cover-link" href="//www.bilibili.tv/en/video/${id}?bstar_from=search"><img alt="Cats &amp; dogs"></a>`
  const section = (kind: string, id: string) => `<li class="all-sheet__item all-sheet__${kind}">${card(id)}</li>`
  const sheet = (markup: string) => `<div class="search-result__main"><ul class="all-sheet">${markup}</ul></div>`

  it('collects only the matching creator’s public upload list', async () => {
    const route = wave4D08Inputs.get('Bilibili海外站')!
    const target = route.resolve('2110876094', 'F5')!
    expect(target.href).toBe('https://www.bilibili.tv/en/space/2110876094')
    expect(route.resolve('../space/2110876094', 'F5')).toBeUndefined()
    const page = (canonical: string) => new Response(`<link rel="canonical" href="${canonical}">${card('123')}
      <div class="personal-space"><div class="space-info"></div><section class="card-section">
      <ul class="section__list"><li>${card('456')}${card('456')}</li></ul></section></div>`)
    await expect(route.readFixed!(target, async () => page(target.href))).resolves.toEqual([{
      id: '456', title: 'Cats & dogs', url: 'https://www.bilibili.tv/en/video/456',
    }])
    await expect(route.readFixed!(target, async () => page('https://www.bilibili.tv/en/space/123')))
      .rejects.toThrow('Bilibili International creator identity does not match')
  })

  it('returns matching video cards and excludes suggested videos', () => {
    const route = wave4D08Search.find(candidate => candidate.sourceName === 'Bilibili海外站')!
    expect(route.resolve('cats & dogs').href).toBe('https://www.bilibili.tv/en/search-result?q=cats+%26+dogs')
    expect(route.parse(sheet(section('recommend', '123') + section('ugc', '456') + section('ugc', '456')))).toEqual([{
      id: '456', title: 'Cats & dogs', url: 'https://www.bilibili.tv/en/video/456',
    }])
    expect(route.parse(sheet(section('no_result', '') + section('recommend', '123')))).toEqual([])
    expect(() => route.parse('<title>Login</title>')).toThrow('Missing Bilibili International search results')
  })

  it('verifies the canonical video before reading its description', () => {
    const route = wave4D08Details.find(candidate => candidate.sourceName === 'Bilibili海外站')!
    const video = { id: '456', title: 'Preview', url: 'https://www.bilibili.tv/en/video/456' }
    expect(route.resolve(video, 'F5')?.href).toBe(video.url)
    expect(route.resolve({ ...video, id: '123' }, 'F5')).toBeUndefined()
    const page = (id: string, content: string) => `<link rel="canonical" href="https://www.bilibili.tv/en/video/${id}"><div class="bstar-meta__desc">${content}</div>`
    expect(route.parse(page('456', 'Description<br>by creator'), video)).toEqual({
      text: 'Description<br>by creator', format: 'html',
    })
    expect(route.parse(page('123', 'Other video'), video)).toBeUndefined()
    expect(route.parse(page('456', ''), video)).toBeUndefined()
  })
})

describe('Odysee native content operations', () => {
  it('uses the Lighthouse search and reads a description by full claim identity', () => {
    const route = wave4D08Search.find(candidate => candidate.sourceName === 'Odysee')!
    expect(route.resolve('hello & world').href).toBe('https://lighthouse.odysee.tv/search?s=hello+%26+world&size=20')
    const id = 'a'.repeat(40)
    const other = 'b'.repeat(40)
    const hits = route.parse(JSON.stringify([
      { claimId: id, name: '@owner' }, { claimId: id, name: '@duplicate' },
      { claimId: other, name: '../wrong' }, { claimId: 'short', name: 'bad' },
    ]))
    expect(hits).toEqual([{ id, title: '@owner', url: 'https://odysee.com/@owner:' + id }])
    expect(() => route.parse('{}')).toThrow('Invalid Odysee search results')
    const detail = wave4D08Details.find(candidate => candidate.sourceName === 'Odysee')!
    const hit = hits[0]!
    expect(detail.resolve(hit, 'F5')?.href).toBe('https://api.na-backend.odysee.com/api/v1/proxy?m=claim_search')
    expect(JSON.parse(detail.postJson!(hit)!)).toMatchObject({ method: 'claim_search', params: { claim_ids: [id] } })
    expect(detail.parse(JSON.stringify({ result: { items: [
      { claim_id: other, value: { description: 'Unrelated' } },
      { claim_id: id, value: { description: 'Actual claim description' } },
    ] } }), hit)).toEqual({ text: 'Actual claim description', format: 'text' })
  })
})

describe('Snapchat public creator content', () => {
  const id = 'W7_EDlXWTBiXAEEniNoMPwAAYZ2F0bnpha3FzAaGux9E0AaGuxspxAAAAAA'
  const other = 'W7_EDlXWTBiXAEEniNoMPwAAYZXhyb2NnbWRqAaGu5y1gAaGu5lfvAAAAAA'
  const highlightId = '029f2cc3-c0df-46c2-b610-485c137f9a0a'
  const spotlightUrl = `https://www.snapchat.com/@nba/spotlight/${id}`

  it('keeps only the selected native Spotlight search results', () => {
    const route = wave4D08Search.find(candidate => candidate.sourceName === 'Snapchat')!
    const query = 'basketball   in-game'
    const canonical = 'https://www.snapchat.com/explore/basketball-in--game'
    expect(route.resolve(query).href).toBe(canonical + '/spotlight')
    const clip = { id, snapId: id, title: 'Player scores', href: `/@nba/spotlight/${id}`, source: 'search', rawCaption: 'Creator caption' }
    const sections = [{ kind: 'profiles', items: [{ ...clip, id: other }] }, { kind: 'spotlight', items: [
      { ...clip, id: other }, { ...clip, href: `https://example.test/@nba/spotlight/${id}` },
      { ...clip, source: 'related' }, clip, clip,
    ] }]
    const page = (reportedQuery: string, initialTab: string, outcome = 'success', rows = sections) => {
      const component = ['$', '$L32', reportedQuery, { data: { query: reportedQuery, sections: rows, outcome }, initialTab }]
      const payload = `2f:${JSON.stringify(component)}\n`
      const scripts = [payload.slice(0, 64), payload.slice(64)].map(chunk => `<script>self.__next_f.push(${JSON.stringify([1, chunk])})</script>`)
      return `<link rel="canonical" href="${canonical}">${scripts.join('')}`
    }
    expect(route.parse(page('basketball in-game', 'spotlight'), query)).toEqual([
      { id, title: 'Player scores', url: spotlightUrl, summary: 'Creator caption' },
    ])
    expect(route.parse(page('basketball in-game', 'spotlight', 'success', []), query)).toEqual([])
    expect(() => route.parse(page('basketball in-game', 'spotlight', 'failed'), query)).toThrow('Snapchat search unavailable')
    expect(() => route.parse(page('basketball in-game', 'top'), query)).toThrow('Missing Snapchat Spotlight search response')
    expect(() => route.parse(page('different query', 'spotlight'), query)).toThrow('Missing Snapchat Spotlight search response')
    expect(() => route.parse(page('basketball in-game', 'spotlight').replace(canonical, 'https://example.test/explore/basketball-in--game'), query))
      .toThrow('Unexpected Snapchat search page')
  })

  it('joins exact Spotlight metadata and reads Stories of the selected public account', async () => {
    const route = wave4D08Inputs.get('Snapchat')!
    const url = route.resolve('NBA', 'F5')!
    expect(url.href).toBe('https://www.snapchat.com/@nba')
    expect(route.resolve('nba/../other', 'F5')).toBeUndefined()
    const spotlight = (id: string) => ({ storyType: 15, storyId: { value: id } })
    const metadata = (id: string, username: string) => ({
      oneLinkParams: { deepLinkUrl: `https://www.snapchat.com/spotlight/${id}` },
      videoMetadata: { name: 'Clip title', uploadDateMs: '1793933625969', creator: { personCreator: { username } } },
      description: 'Creator caption', llmDescription: 'Generated description',
    })
    const page = {
      userProfile: { $case: 'publicProfileInfo', publicProfileInfo: { username: 'nba' } },
      spotlightHighlights: [spotlight(id), spotlight(other), spotlight(id)],
      spotlightStoryMetadata: [metadata(other, 'stranger'), metadata(id, 'nba')],
      curatedHighlights: [{ storyType: 3, highlightId: { value: highlightId }, storyTitle: { value: 'Saved Story' } }],
    }
    const fetcher = async () => new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: page } })}</script>`)
    expect(await route.readFixed!(url, fetcher)).toEqual([
      { id, title: 'Clip title', url: spotlightUrl, publishedAt: '2026-11-06T02:53:45.969Z', content: { text: 'Creator caption', format: 'text' } },
      { id: highlightId, title: 'Saved Story', url: `https://www.snapchat.com/@nba/highlight/${highlightId}` },
    ])
    page.userProfile.publicProfileInfo.username = 'stranger'
    await expect(route.readFixed!(url, fetcher)).rejects.toThrow('Invalid Snapchat public profile publications')
  })

  it('keeps the selected hashtag’s ranked public Spotlight cards', async () => {
    const route = wave4D08Inputs.get('Snapchat')!
    const url = route.resolve('#SportsTrivia', 'F4')!
    expect(url.href).toBe('https://www.snapchat.com/tag/SportsTrivia')
    expect(route.resolve('../explore', 'F4')).toBeUndefined()
    const card = (rawSnapId: string, viewCount: string, caption: string) => ({
      card: { $case: 'singleSnapStoryCard', singleSnapStoryCard: {
        snaps: [{ rawSnapId, creatorInfo: { userName: 'nba' }, snapDescription: { text: caption } }],
        engagementStats: { viewCount },
      } },
    })
    const lower = card(other, '1500', 'Second caption')
    const higher = card(id, '2000', 'First caption')
    const tile = (href: string) => `<div data-testid="spotlight-media"><a href="${href}">Spotlight</a></div>`
    const otherUrl = `https://www.snapchat.com/@nba/spotlight/${other}`
    const read = (hrefs: string[], tagID = 'SportsTrivia') => route.readFixed!(url, async () => new Response(
      `<link rel="canonical" href="${url}"><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        page: '/tag/[tagID]', query: { tagID }, props: { pageProps: { hashtag: tagID, spotlights: [lower, higher] } },
      })}</script>${hrefs.map(tile).join('')}`,
    ))
    expect(await read([spotlightUrl.replace('@nba', '@stranger'), spotlightUrl, otherUrl])).toEqual([
      { id, title: 'First caption', url: spotlightUrl, summary: 'First caption' },
      { id: other, title: 'Second caption', url: otherUrl, summary: 'Second caption' },
    ])
    await expect(read([otherUrl, spotlightUrl])).rejects.toThrow('Snapchat hashtag Spotlight ranking changed')
    await expect(read([spotlightUrl], 'basketball')).rejects.toThrow('Invalid Snapchat hashtag Spotlights')
    await expect(read([spotlightUrl.replace('@nba', '@stranger')])).rejects.toThrow('Missing Snapchat hashtag Spotlight cards')
  })

  it('reads the creator caption from the matching Spotlight page', () => {
    const route = wave4D08Details.find(candidate => candidate.sourceName === 'Snapchat')!
    const item = { id, title: 'Clip', url: spotlightUrl }
    expect(route.resolve(item, 'F5')?.href).toBe(spotlightUrl)
    expect(route.resolve({ ...item, id: other }, 'F5')).toBeUndefined()
    const page = (url: string) => `<link rel="canonical" href="${url}"><meta property="og:description" content="Generated description"><div data-testid="spotlight-caption">Visible <em>caption</em></div>`
    expect(route.parse(page(spotlightUrl), item)).toEqual({ text: 'Visible <em>caption</em>', format: 'html' })
    expect(route.parse(page(spotlightUrl.replace(id, other)), item)).toBeUndefined()
  })
})

describe('Dailymotion native video operations', () => {
  it('reads query results and the matched public video description', () => {
    const search = wave4D08Search.find(candidate => candidate.sourceName === 'Dailymotion')!
    expect(search.resolve('two words').searchParams.get('search')).toBe('two words')
    const video = { id: 'x8ggadm', title: 'Animation', url: 'https://www.dailymotion.com/video/x8ggadm', description: 'Description' }
    expect(search.parse(JSON.stringify({ list: [video] }))).toEqual([{
      id: video.id, title: video.title, url: video.url, summary: video.description,
    }])
    const detail = wave4D08Details.find(candidate => candidate.sourceName === 'Dailymotion')!
    expect(detail.resolve(video, 'F5')?.pathname).toBe('/video/x8ggadm')
    expect(detail.parse(JSON.stringify(video), video)).toEqual({ text: video.description, format: 'text' })
    expect(detail.parse(JSON.stringify({ ...video, url: 'https://www.dailymotion.com/video/x123' }), video)).toBeUndefined()
  })
})

it('searches current TikTok LIVE rooms and reads metadata for the retained room', () => {
  const search = wave4D08Search.find(candidate => candidate.sourceName === 'TikTok Live')!
  const url = search.resolve('cooking & crafts')
  expect(url.pathname).toBe('/api/search/live/full/')
  expect(url.searchParams.get('keyword')).toBe('cooking & crafts')
  expect(url.searchParams.get('offset')).toBe('0')
  const roomId = '7704823077112122125'
  const ownerId = '6870686408748041221'
  const room = {
    id_str: roomId, status: 2, title: 'Cook along', owner: { id_str: ownerId, display_id: 'creator' },
    start_time: 1793918981, age_restricted: { restricted: false },
  }
  const response = (...rooms: object[]) => JSON.stringify({ status_code: 0, data: rooms.map(value => ({
    live_info: { raw_data: JSON.stringify(value) },
  })) })
  const items = search.parse(response(room, room, { ...room, id_str: '7704823077112122126', status: 4 }))
  expect(items).toEqual([{ id: `room:${roomId}`, title: 'Cook along', url: 'https://www.tiktok.com/@creator/live',
    publishedAt: new Date(room.start_time * 1000).toISOString() }])
  expect(search.parse(response())).toEqual([])
  expect(() => search.parse('{"status_code":8,"data":[]}')).toThrow('TikTok LIVE search unavailable')
  const detail = wave4D08Details.find(candidate => candidate.sourceName === 'TikTok Live')!
  const item = items[0]!
  expect(detail.resolve(item, 'F5')?.href).toBe(`https://webcast.tiktok.com/webcast/room/info/?aid=1988&room_id=${roomId}`)
  expect(detail.resolve({ ...item, url: 'https://example.test/@creator/live' }, 'F5')).toBeUndefined()
  const metadata = {
    ...room, owner_user_id_str: ownerId, is_gated_room: false, secret_room_access: false, live_sub_only: 0,
    introduction: 'Tonight we make soup.',
  }
  const body = (value: object) => JSON.stringify({ status_code: 0, data: value })
  expect(detail.parse(body(metadata), item)).toEqual({ text: 'Cook along\n\nTonight we make soup.', format: 'text' })
  expect(detail.parse(body({ ...metadata, id_str: '7704823077112122126' }), item)).toBeUndefined()
  expect(detail.parse(body({ ...metadata, status: 4 }), item)).toBeUndefined()
  expect(detail.parse(body({ ...metadata, is_gated_room: true }), item)).toBeUndefined()
  expect(detail.parse(body({ ...metadata, owner: { ...room.owner, display_id: 'other' } }), item)).toBeUndefined()
})

describe('Facebook Watch public Reel detail', () => {
  it('returns only the exact seeded Reel caption even when other feed records are present', () => {
    const route = wave4D08Details.find(entry => entry.sourceName === 'Facebook Watch')!
    const item = { id: '1501', title: 'Reel', url: 'https://www.facebook.com/reel/1501' }
    const story = { message: { text: 'Original caption' }, short_form_video_context: {
      shareable_url: item.url, video: { __typename: 'Video', id: '1501' },
    } }
    const relay = (id: string) => JSON.stringify({ require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
      ['RelayPrefetchedStreamCache', 'next', null, ['adp_FBReelsRootWithEntrypointQueryRelayPreloader_fixture',
        { __bbox: { result: { data: { video: { id, creation_story: story },
          viewer: { lasso_blue_feed: { edges: [{ node: story }] } } } } } }]],
    ] } }]]] })
    const html = (id: string) => `<script type="application/json" data-sjs>${relay(id)}</script>`
    expect(route.resolve(item, 'F1')?.href).toBe(item.url + '/')
    expect(route.parse(html('1501'), item)).toEqual({ text: 'Original caption', format: 'text' })
    expect(route.parse(html('1502'), item)).toBeUndefined()
  })
})
