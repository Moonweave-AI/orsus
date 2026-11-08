import { expect, it } from 'vitest'
import { federatedFixedDetails, federatedInstanceDetails, federatedSearchRoutes } from '../src/routes/federated-native.ts'

it('selects public Pleroma statuses and rejects a detail for a different canonical post', () => {
  const source = federatedSearchRoutes[0]!
  const site = new URL('https://pleroma.soykaf.com')
  const target = source.resolve('language & tools', site)!
  expect(target.origin).toBe(site.origin)
  expect(target.searchParams.get('q')).toBe('language & tools')
  expect(target.searchParams.get('type')).toBe('statuses')
  expect(target.searchParams.get('resolve')).toBe('false')
  const status = { id: 'BBoghLaBQKuqmuZ32G', url: 'https://other.example/notice/8', visibility: 'public', content: '<p>Published.</p>' }
  if (!source.parse) throw new Error('Expected a direct status search parser')
  const items = source.parse(JSON.stringify({ statuses: [
    status, { ...status, visibility: 'unlisted' }, { ...status, spoiler_text: 'CW' }, { ...status, reblog: status },
  ] }), 'language & tools')
  expect(items).toEqual([{ id: status.id, url: status.url, title: 'Published.' }])
  const detail = federatedInstanceDetails.find(route => route.sourceName === 'Pleroma Akkoma')
  if (!detail?.parse) throw new Error('Expected a direct status detail parser')
  expect(detail.resolve(items[0]!, 'F3', site)?.href).toBe(`${site.origin}/api/v1/statuses/${status.id}`)
  expect(detail.parse(JSON.stringify(status), items[0]!)).toEqual({ text: '<p>Published.</p>', format: 'html' })
  expect(detail.parse(JSON.stringify({ ...status, url: 'https://other.example/notice/9' }), items[0]!)).toBeUndefined()
  expect(detail.parse(JSON.stringify({ ...status, visibility: 'private' }), items[0]!)).toBeUndefined()
})

it('reads only the retained Mastodon status on the selected instance', () => {
  const site = new URL('https://fosstodon.org/@fosstodon')
  const permalink = `${site.href}/117377852752602059`
  const item = { id: permalink, url: permalink, title: 'Notice' }
  const route = federatedInstanceDetails.find(value => value.sourceName === 'Mastodon')
  if (!route?.parse) throw new Error('Expected a direct status detail parser')
  expect(route.resolve(item, 'F5', site)?.href).toBe('https://fosstodon.org/api/v1/statuses/117377852752602059')
  expect(route.resolve(item, 'F5', new URL('https://other.example'))).toBeUndefined()
  const response = { id: '117377852752602059', url: permalink, visibility: 'public', content: '<p>Native post.</p>' }
  expect(route.parse(JSON.stringify(response), item)).toEqual({ text: '<p>Native post.</p>', format: 'html' })
  expect(route.parse(JSON.stringify({ ...response, id: '1' }), item)).toBeUndefined()
  expect(federatedFixedDetails.find(value => value.sourceName === 'Mastodon')?.resolve(item, 'F3')?.origin).toBe(site.origin)
})

it('uses the selected Misskey host for both anonymous JSON POST requests', async () => {
  const site = new URL('https://misskey.example')
  const search = federatedSearchRoutes.find(route => route.sourceName === 'Misskey')
  const detail = federatedInstanceDetails.find(route => route.sourceName === 'Misskey')
  if (!search?.read || !detail?.read) throw new Error('Expected Misskey search and detail')
  const note = { id: 'abcd1234', visibility: 'public', text: 'One note', createdAt: '2026-11-06T02:10:00.000Z' }
  const url = search.resolve('picture & bridge', site)!
  const hits = await search.read(url, async (target, body) => {
    expect(target.href).toBe('https://misskey.example/api/notes/search')
    expect(JSON.parse(body!)).toEqual({ query: 'picture & bridge', limit: 20 })
    return JSON.stringify([note, { ...note, id: 'other', visibility: 'followers' }, { ...note, id: 'warn', cw: 'Warning' }])
  }, 'picture & bridge')
  expect(hits).toEqual([{ id: note.id, title: note.text, url: `https://misskey.example/notes/${note.id}`, publishedAt: note.createdAt }])
  const hit = hits[0]!
  expect(detail.resolve(hit, 'F3', new URL('https://other.example'))).toBeUndefined()
  const show = detail.resolve(hit, 'F3', site)!
  expect(await detail.read(show, async (target, body) => {
    expect(target.href).toBe('https://misskey.example/api/notes/show')
    expect(JSON.parse(body!)).toEqual({ noteId: note.id })
    return JSON.stringify(note)
  }, hit)).toEqual({ text: note.text, format: 'text' })
  expect(await detail.read(show, async () => JSON.stringify({ ...note, id: 'other' }), hit)).toBeUndefined()
})

it('searches a selected Pixelfed hashtag and reads only the matching public ActivityPub object', async () => {
  const site = new URL('https://photos.example')
  const search = federatedSearchRoutes.find(route => route.sourceName === 'Pixelfed')
  const detail = federatedInstanceDetails.find(route => route.sourceName === 'Pixelfed')
  if (!search?.read || !detail?.parse) throw new Error('Expected Pixelfed hashtag search and detail')
  expect(search.resolve('a phrase', site)).toBeUndefined()
  const url = search.resolve('#flowers', site)!
  const post = { id: '123', visibility: 'public', url: 'https://photos.example/p/author/123', content: '<p>In bloom</p>' }
  const hits = await search.read(url, async (target) => {
    expect(target.href).toBe('https://photos.example/api/v2/discover/tag?hashtag=flowers&page=1')
    return JSON.stringify({ hashtag: { name: 'Flowers' }, tags: [
      { status: post }, { status: { ...post, id: '234', url: 'https://foreign.example/p/author/234' } },
    ] })
  }, '#flowers')
  expect(hits).toEqual([{ id: '123', url: post.url, title: 'In bloom' }, {
    id: '234', url: 'https://foreign.example/p/author/234', title: 'In bloom', content: { text: post.content, format: 'html' },
  }])
  const hit = hits[0]!
  expect(detail.resolve(hit, 'F3', site)?.href).toBe(post.url)
  expect(detail.resolve(hits[1]!, 'F3', site)).toBeUndefined()
  const object = { type: 'Note', id: post.url, url: post.url, to: ['https://www.w3.org/ns/activitystreams#Public'], content: post.content }
  expect(detail.parse(JSON.stringify(object), hit)).toEqual({ text: post.content, format: 'html' })
  expect(detail.parse(JSON.stringify({ ...object, to: [], cc: object.to }), hit)).toBeUndefined()
  expect(detail.parse(JSON.stringify({ ...object, id: post.url + '4' }), hit)).toBeUndefined()
})

it('looks up an ActivityPub object ID on the selected actor origin and reads the same public object', async () => {
  const site = new URL('https://federation.example/users/author')
  const search = federatedSearchRoutes.find(route => route.sourceName === 'ActivityPub实例')
  const detail = federatedInstanceDetails.find(route => route.sourceName === 'ActivityPub实例')
  if (!search?.read || !detail?.parse) throw new Error('Expected ActivityPub object search and detail')
  const item = { id: `${site.href}/statuses/123`, url: 'https://federation.example/@author/123', title: 'Public' }
  expect(search.resolve('https://other.example/notice/123', site)).toBeUndefined()
  const target = search.resolve(item.id, site)!
  const post = { ...item, type: 'Article', to: 'as:Public', content: '<p>Public</p>' }
  const response = JSON.stringify(post)
  expect(await search.read(target, async () => response, item.id)).toEqual([item])
  expect(await search.read(target, async () => JSON.stringify({ ...post, id: `${item.id}4` }), item.id)).toEqual([])
  expect(detail.resolve(item, 'F5', site)?.href).toBe(item.id)
  expect(detail.resolve({ ...item, id: 'https://other.example/notice/123' }, 'F5', site)).toBeUndefined()
  expect(detail.parse(response, item)).toEqual({ format: 'html', text: '<p>Public</p>' })
})
