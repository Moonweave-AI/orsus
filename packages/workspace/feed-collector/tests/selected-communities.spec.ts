import { expect, it, vi } from 'vitest'
import { selectedCommunityDetails, selectedCommunityInputs } from '../src/platform-batches/wave4/d09-selected-communities.ts'

const inputs = new Map(selectedCommunityInputs)
const details = new Map(selectedCommunityDetails.map(route => [route.sourceName, route]))

it('collects normal topics for one Bangumi group and verifies the opening post', async () => {
  const source = 'Bangumi番组计划'
  const adapter = inputs.get(source)!
  const route = details.get(source)!
  const url = adapter.resolve('https://bgm.tv/group/boring/forum', 'F3')!
  const topic = { id: 123, parentID: 364, creatorID: 65, state: 0, display: 1, title: 'Anime books' }
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ id: 364, name: 'boring', accessible: true, nsfw: false }))
    .mockResolvedValueOnce(Response.json({ data: [topic, { ...topic, id: 124, parentID: 7 }, { ...topic, id: 125, display: 0 }] }))
  const items = await adapter.readFixed!(url, fetcher)
  expect(fetcher.mock.calls.map(([target]) => (typeof target === 'string' ? target : target instanceof URL ? target.href : target.url))).toEqual([
    'https://next.bgm.tv/p1/groups/boring', 'https://next.bgm.tv/p1/groups/boring/topics?limit=20',
  ])
  expect(items).toEqual([{ id: '123', url: 'https://bgm.tv/group/topic/123', title: topic.title }])
  expect(route.resolve(items[0]!, 'F3')?.pathname).toBe('/p1/groups/-/topics/123')
  const detail = { ...topic, group: { nsfw: false }, replies: [{ state: 0, creatorID: 65, content: 'Thread opening' }] }
  expect(route.parse(JSON.stringify(detail), items[0]!)).toEqual({ text: 'Thread opening', format: 'text' })
  expect(route.parse(JSON.stringify({ ...detail, id: 124 }), items[0]!)).toBeUndefined()
})

it('reads AniList media list activity for the selected work and type', async () => {
  const adapter = inputs.get('AniList')!
  const url = adapter.resolve('https://anilist.co/anime/1/Cowboy-Bebop/', 'F3')!
  const media = { id: 1, type: 'ANIME', title: { romaji: 'Cowboy Bebop' } }
  const activity = { id: 23, media, siteUrl: 'https://anilist.co/activity/23', user: { name: 'Viewer' }, status: 'watched episode', progress: '1' }
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    expect((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)).toBe('https://graphql.anilist.co/')
    expect(init?.method).toBe('POST')
    if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
    const query: unknown = expect.stringContaining('mediaId: $id, type: MEDIA_LIST')
    expect(JSON.parse(init.body)).toMatchObject({ variables: { id: 1 }, query })
    return Response.json({ data: { Media: media, Page: { activities: [activity, { ...activity, media: { ...media, id: 2 } }] } } })
  })
  expect(await adapter.readFixed!(url, fetcher)).toEqual([{
    id: '23', title: 'Viewer watched episode 1 Cowboy Bebop', url: activity.siteUrl,
    content: { text: 'Viewer watched episode 1 Cowboy Bebop', format: 'text' },
  }])
  const manga = adapter.resolve('https://anilist.co/manga/1/', 'F3')!
  await expect(adapter.readFixed!(manga, fetcher)).rejects.toThrow('Unexpected AniList work')
})

it('keeps Game Jolt posts only from the selected published community channel', async () => {
  const adapter = inputs.get('Game Jolt')!
  const route = details.get('Game Jolt')!
  const url = adapter.resolve('https://gamejolt.com/c/fnaf/creations', 'F3')!
  expect(url.searchParams.getAll('channels[]')).toEqual(['new', 'creations'])
  const community = { community: { id: 3, path: 'fnaf' }, channel: { community_id: 3, title: 'creations', visibility: 'published' } }
  const slug = 'nightmare-beyond-disney-vdv8crkh'
  const post = { id: 25, hash: 'vdv8crkh', slug, url: `https://gamejolt.com/p/${slug}`, status: 'active', leadStr: 'Nightmare',
    communities: [community], lead_content: JSON.stringify({ content: [{ type: 'paragraph', content: [{ type: 'text', text: 'The original post' }] }] }) }
  const item = { type: 'post-add', action_resource: 'Fireside_Post', action_resource_id: 25, action_resource_model: post }
  const denied = { ...item, action_resource_id: 26, action_resource_model: { ...post, id: 26, communities: [
    { ...community, channel: { ...community.channel, visibility: 'unpublished' } },
  ] } }
  const items = await adapter.readFixed!(url,
    vi.fn<typeof fetch>().mockResolvedValue(Response.json({ payload: { items: [item, denied] } })))
  expect(items).toEqual([{ id: '25', title: post.leadStr, url: post.url }])
  expect(route.resolve(items[0]!, 'F3')?.pathname).toBe('/site-api/web/posts/view/vdv8crkh')
  expect(route.parse(JSON.stringify({ payload: { post } }), items[0]!)).toEqual({ format: 'text', text: 'The original post' })
  expect(route.parse(JSON.stringify({ payload: { post: { ...post, id: 26 } } }), items[0]!)).toBeUndefined()
})

it('uses the Goodreads discussion board and exact topic opening', async () => {
  const adapter = inputs.get('Goodreads')!
  const route = details.get('Goodreads')!
  const url = adapter.resolve('220', 'F3')!
  const group = '<link rel="canonical" href="https://www.goodreads.com/group/show/220-librarians">'
  const topic = '<div id="discussionBoard"><a class="mediumText" href="/topic/show/45-title">Books &amp; readers</a></div>'
  const sidebar = '<a class="mediumText" href="/topic/show/90-unrelated">Unrelated</a>'
  const items = await adapter.read!(url, async () => group + topic + sidebar)
  expect(items).toEqual([{ id: '45', url: 'https://www.goodreads.com/topic/show/45-title', title: 'Books & readers' }])
  await expect(adapter.read!(url, async () => group.replace('220-', '221-') + topic)).rejects.toThrow('Unexpected Goodreads group discussions')
  const page = `<link rel="canonical" href="${items[0]!.url}"><div id="comment_list"><div class="comment"><div id="comment_number_1"></div><div class="reviewText">First paragraph<br>Second paragraph</div></div></div>`
  expect(route.parse(page, items[0]!)).toEqual({ format: 'text', text: 'First paragraph\nSecond paragraph' })
  expect(route.parse(page.replace('/45-', '/46-'), items[0]!)).toBeUndefined()
})

it('queries disclosed HackerOne reports from the selected program and never promotes a generated summary to the original', async () => {
  const source = 'HackerOne公开披露'
  const adapter = inputs.get(source)!
  const route = details.get(source)!
  const url = adapter.resolve('WordPress', 'F3')!
  expect(url.searchParams.get('queryString')).toBe('disclosed:true AND team:"WordPress"')
  const report = { id: 55, type: 'hacktivity_item', attributes: { title: 'Public report', url: 'https://hackerone.com/reports/55', disclosed: true },
    relationships: { program: { data: { attributes: { name: 'WordPress' } } },
      report_generated_content: { data: { attributes: { hacktivity_summary: 'Generated summary' } } } } }
  const unrelated = { ...report, relationships: { program: { data: { attributes: { name: 'Elsewhere' } } } } }
  const hidden = { ...report, attributes: { ...report.attributes, disclosed: false } }
  const items = await adapter.readFixed!(url, vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [report, unrelated, hidden] })))
  expect(items).toEqual([{ id: '55', title: 'Public report', url: report.attributes.url, summary: 'Generated summary' }])
  expect(route.resolve(items[0]!, 'F3')?.href).toBe('https://hackerone.com/graphql')
  const body = { id: Buffer.from('gid://hackerone/Report/55').toString('base64'), vulnerability_information: 'Original', disclosed_at: '2026-11-06T10:00:00Z' }
  expect(route.parse(JSON.stringify({ data: { report: body } }), items[0]!)).toEqual({ format: 'text', text: 'Original' })
  expect(route.parse(JSON.stringify({ data: { report: { ...body, disclosed_at: null } } }), items[0]!)).toBeUndefined()
  const discussion = { ...body, vulnerability_information: null, activities: { nodes: [
    { __typename: 'ActivitiesComment', internal: true, message: 'Internal comment' },
    { __typename: 'ActivitiesComment', internal: null, message: 'Public comment' },
    { __typename: 'ActivitiesComment', message: 'Missing visibility field' },
    { __typename: 'ActivitiesBugFiled', message: 'Not a comment' },
  ] } }
  expect(route.parse(JSON.stringify({ data: { report: discussion } }), items[0]!))
    .toEqual({ format: 'text', text: 'Public comment', truncated: true })
})
