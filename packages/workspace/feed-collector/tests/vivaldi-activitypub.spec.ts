import { describe, expect, it, vi } from 'vitest'
import { activityPubInput } from '../src/routes/activitypub.ts'
import { federatedInstanceDetails, federatedSearchRoutes } from '../src/routes/federated-native.ts'

const actor = new URL('https://social.vivaldi.net/users/Vivaldi')
const account = { id: '109338455962321184', username: 'Vivaldi', acct: 'Vivaldi', uri: actor.href }
const post = {
  id: '117570825895926478', uri: `${actor.href}/statuses/117570825895926478`,
  url: 'https://social.vivaldi.net/@Vivaldi/117570825895926478', visibility: 'public', reblog: null,
  account, content: '<p>Full <b>Vivaldi</b> author update.</p>', created_at: '2026-11-06T18:07:12.251Z',
}

function response(profile: unknown = account, posts: unknown = [post]) {
  return vi.fn<(url: URL) => Promise<string>>().mockResolvedValueOnce(JSON.stringify(profile)).mockResolvedValueOnce(JSON.stringify(posts))
}

describe('Vivaldi Social public actor posts', () => {
  it('retains the selected native actor and ActivityPub object IDs with their full HTML', async () => {
    const get = response()
    await expect(activityPubInput.read?.(actor, get)).resolves.toEqual([{
      id: post.uri, title: 'Full Vivaldi author update.', url: post.url, publishedAt: post.created_at,
      content: { format: 'html', text: post.content },
    }])
    expect(get.mock.calls.map(([url]) => url.href)).toEqual([
      'https://social.vivaldi.net/api/v1/accounts/lookup?acct=Vivaldi',
      'https://social.vivaldi.net/api/v1/accounts/109338455962321184/statuses?limit=30&exclude_reblogs=true',
    ])
  })

  it('excludes boosts and restricted posts, preserves warnings, and deduplicates exact posts', async () => {
    const get = response(account, [post, post,
      { ...post, reblog: { id: 'other' } }, { ...post, visibility: 'unlisted' },
      { ...post, id: '2', uri: `${actor.href}/statuses/2`, url: 'https://social.vivaldi.net/@Vivaldi/2', spoiler_text: 'Warning' },
    ])
    await expect(activityPubInput.read?.(actor, get)).resolves.toEqual([
      { id: post.uri, title: 'Full Vivaldi author update.', url: post.url, publishedAt: post.created_at, content: { format: 'html', text: post.content } },
      { id: `${actor.href}/statuses/2`, title: 'Warning', url: 'https://social.vivaldi.net/@Vivaldi/2', publishedAt: post.created_at },
    ])
  })

  it.each([
    { ...account, uri: 'https://social.vivaldi.net/users/Other' },
    { ...account, acct: 'Vivaldi@elsewhere.example' },
    { ...account, suspended: true },
  ])('rejects a mismatched or unavailable provider author: %j', async (profile) => {
    const get = response(profile)
    await expect(activityPubInput.read?.(actor, get)).rejects.toThrow('different author')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ ...post, account: { ...account, id: '999' } }],
    [{ ...post, uri: 'https://social.vivaldi.net/users/Other/statuses/117570825895926478' }],
    [{ ...post, url: 'https://elsewhere.example/@Vivaldi/117570825895926478' }],
    { error: 'Unauthorized' },
  ])('rejects error payloads or inconsistent post identity: %j', async (posts) => {
    await expect(activityPubInput.read?.(actor, response(account, posts))).rejects.toThrow()
  })

  it('propagates HTTP/auth transport failures instead of manufacturing an empty feed', async () => {
    const unavailable = new Error('HTTP 401')
    const get = vi.fn<(url: URL) => Promise<string>>().mockRejectedValue(unavailable)
    await expect(activityPubInput.read?.(actor, get)).rejects.toBe(unavailable)
    expect(get).toHaveBeenCalledTimes(1)
    await expect(activityPubInput.read?.(actor, response(account, []))).resolves.toEqual([])
  })

  it('finds and reads the exact native federation object without requesting a signed federation document', async () => {
    const search = federatedSearchRoutes.find(route => route.sourceName === 'ActivityPub实例')
    const detail = federatedInstanceDetails.find(route => route.sourceName === 'ActivityPub实例')
    if (!search?.read || !detail?.parse) throw new Error('Missing ActivityPub native operations')
    const target = search.resolve(post.uri, actor)!
    const request = vi.fn<(url: URL) => Promise<string>>().mockResolvedValue(JSON.stringify(post))
    const items = await search.read(target, request, post.uri)
    expect(items).toMatchObject([{ id: post.uri, url: post.url, content: { text: post.content, format: 'html' } }])
    expect(request.mock.calls[0]?.[0].href).toBe('https://social.vivaldi.net/api/v1/statuses/' + post.id)
    const item = items[0]!
    expect(detail.resolve(item, 'F5', actor)?.href).toBe('https://social.vivaldi.net/api/v1/statuses/' + post.id)
    expect(detail.parse(JSON.stringify(post), item)).toEqual({ text: post.content, format: 'html' })
    expect(detail.parse(JSON.stringify(post), { ...item, url: 'https://social.vivaldi.net/@Other/' + post.id })).toBeUndefined()
    expect(detail.parse(JSON.stringify({ ...post, id: '2', uri: `${actor.href}/statuses/2`, url: 'https://social.vivaldi.net/@Vivaldi/2' }),
      { id: post.uri, title: 'Retained object without a URL' })).toBeUndefined()
    await expect(search.read(target, async () => JSON.stringify({ error: 'Unauthorized' }), post.uri)).rejects.toThrow('Invalid Vivaldi Social status')
  })
})
