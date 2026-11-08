import { describe, expect, it, vi } from 'vitest'
import { activityPubInput } from '../src/routes/activitypub.ts'

const actor = new URL('https://example.org/users/example')
const outbox = `${actor.href}/outbox`
const first = `${outbox}?page=1`
const audience = 'https://www.w3.org/ns/activitystreams#Public'

describe('ActivityPub actor outbox', () => {
  it('reads public posts from same-origin followed actors', async () => {
    const followed = new URL('https://example.org/users/friend')
    const endpoint = activityPubInput.resolve('@example@example.org', 'F2')!
    expect(endpoint.searchParams.get('cantilune-flow')).toBe('following')
    const get = vi.fn<(url: URL) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify({
        subject: 'acct:example@example.org',
        links: [{ rel: 'self', type: 'application/activity+json', href: actor.href }],
      }))
      .mockResolvedValueOnce(JSON.stringify({ id: actor.href, following: `${actor.href}/following` }))
      .mockResolvedValueOnce(JSON.stringify({ type: 'OrderedCollection', orderedItems: [followed.href, 'https://other.example/users/remote'] }))
      .mockResolvedValueOnce(JSON.stringify({ id: followed.href, outbox: `${followed.href}/outbox` }))
      .mockResolvedValueOnce(JSON.stringify({
        type: 'OrderedCollection',
        orderedItems: [{
          type: 'Create', actor: followed.href,
          object: { id: 'https://example.org/posts/9', type: 'Note', to: [audience], content: '<p>Followed</p>', published: '2026-11-05T00:00:00.000Z' },
        }],
      }))
    expect(await activityPubInput.read?.(endpoint, get)).toEqual([{
      id: 'https://example.org/posts/9', url: 'https://example.org/posts/9', title: 'Followed', publishedAt: '2026-11-05T00:00:00.000Z',
    }])
  })

  it('reads the first ordered page and includes only listed creations of that actor', async () => {
    const create = (id: string, to: string, author = actor.href) => ({
      type: 'Create', actor: author,
      object: { id: `https://example.org/posts/${id}`, type: 'Note', to: [to], content: '<p>Public <b>note</b></p>' },
    })
    const get = vi.fn<(url: URL) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify({ id: actor.href, outbox }))
      .mockResolvedValueOnce(JSON.stringify({ type: 'OrderedCollection', first }))
      .mockResolvedValueOnce(JSON.stringify({
        type: 'OrderedCollectionPage',
        orderedItems: [create('1', audience), create('2', 'https://example.org/followers'), create('3', audience, 'https://example.org/users/another'), create('1', audience)],
      }))
    expect(await activityPubInput.read?.(actor, get)).toEqual([
      { id: 'https://example.org/posts/1', url: 'https://example.org/posts/1', title: 'Public note', content: { format: 'html', text: '<p>Public <b>note</b></p>' } },
    ])
    expect(get.mock.calls.map(([url]) => url.href)).toEqual([actor.href, outbox, first])
  })

  it('retains outbox bodies for the selected actor without exposing warned or restricted text', async () => {
    const create = (id: string, attributes: Record<string, unknown> = {}) => ({
      type: 'Create', actor: actor.href,
      object: {
        id: `https://example.org/posts/${id}`, type: 'Note', attributedTo: actor.href,
        to: [audience], content: '<p>Full text</p>', ...attributes,
      },
    })
    const get = vi.fn<(url: URL) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify({ id: actor.href, outbox }))
      .mockResolvedValueOnce(JSON.stringify({
        type: 'OrderedCollection',
        orderedItems: [
          create('1', { attributedTo: [{ id: actor.href, type: 'Person' }] }), create('2', { summary: '<p>Content warning</p>' }),
          create('3', { sensitive: true }), create('4', { to: [`${actor.href}/followers`], cc: [audience] }),
          create('5', { attributedTo: 'https://example.org/users/another' }),
        ],
      }))
    expect(await activityPubInput.read?.(actor, get)).toEqual([
      { id: 'https://example.org/posts/1', url: 'https://example.org/posts/1', title: 'Full text', content: { text: '<p>Full text</p>', format: 'html' } },
      { id: 'https://example.org/posts/2', url: 'https://example.org/posts/2', title: 'Content warning' },
      { id: 'https://example.org/posts/3', url: 'https://example.org/posts/3', title: 'https://example.org/posts/3' },
    ])
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('discovers the actor from its WebFinger handle without following foreign self links', async () => {
    const endpoint = activityPubInput.resolve('@example@example.org', 'F5')!
    expect(endpoint.pathname).toBe('/.well-known/webfinger')
    expect(endpoint.searchParams.get('resource')).toBe('acct:example@example.org')

    const get = vi.fn<(url: URL) => Promise<string>>()
      .mockResolvedValueOnce(JSON.stringify({
        subject: 'acct:example@example.org',
        links: [{ rel: 'self', type: 'application/activity+json', href: actor.href }],
      }))
      .mockResolvedValueOnce(JSON.stringify({ id: actor.href, outbox }))
      .mockResolvedValueOnce(JSON.stringify({ type: 'OrderedCollection', totalItems: 0 }))
    expect(await activityPubInput.read?.(endpoint, get)).toEqual([])
    expect(get.mock.calls.map(([url]) => url.href)).toEqual([endpoint.href, actor.href, outbox])

    const foreign = vi.fn().mockResolvedValue(JSON.stringify({
      subject: 'acct:example@example.org',
      links: [{ rel: 'self', type: 'application/activity+json', href: 'https://other.example/users/example' }],
    }))
    await expect(activityPubInput.read?.(endpoint, foreign)).rejects.toThrow('same-origin')
    expect(foreign).toHaveBeenCalledTimes(1)
  })

  it('refuses cross-origin and cyclic outbox references', async () => {
    const foreign = vi.fn().mockResolvedValue(JSON.stringify({ id: actor.href, outbox: 'https://other.example/outbox' }))
    await expect(activityPubInput.read?.(actor, foreign)).rejects.toThrow('same-origin')
    expect(foreign).toHaveBeenCalledTimes(1)

    const cyclic = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ id: actor.href, outbox }))
      .mockResolvedValueOnce(JSON.stringify({ type: 'OrderedCollection', first: outbox }))
    await expect(activityPubInput.read?.(actor, cyclic)).rejects.toThrow('Cyclic')
    expect(cyclic).toHaveBeenCalledTimes(2)
  })
})
