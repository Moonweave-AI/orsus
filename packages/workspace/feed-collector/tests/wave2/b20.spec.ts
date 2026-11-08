import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b20.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)!
const parse = (sourceName: string, flow: string) => route(sourceName, flow).parse!
const pubkey = '82341f882b6eabcd2ba7f1ef90aad961cf074af15b9ef44a09f9d2a8fbfbe6a2'
const noteId = '4ca29985eddf3722a8d997d8f63a96a81ece89506b7ac3145fd728a55e6e983d'
const createdAt = 1793807172

describe('b20 public parsers', () => {
  it('keeps Nostr notes and drops other kinds', () => {
    const body = JSON.stringify({ notes: [
      { event: { id: noteId, kind: 1, content: ' GM \n hello ', created_at: createdAt } },
      { event: { id: 'b'.repeat(64), kind: 6, content: 'repost' } },
      { event: { id: 'short', kind: 1, content: 'bad' } },
    ] })
    expect(parse('Nostr', 'F4')(body)).toEqual([{
      id: noteId, title: 'GM hello', url: `https://njump.me/${noteId}`, publishedAt: new Date(createdAt * 1000).toISOString(),
    }])
    expect(parse('Nostr', 'F3')(body)).toEqual(parse('Nostr', 'F4')(body))
    expect(route('Nostr', 'F3').url).not.toBe(route('Nostr', 'F4').url)
    expect(() => parse('Nostr', 'F4')('{"notes":{}}')).toThrow('Invalid Nostr notes')
    expect(publicRoutes.every(item => item.url.startsWith('https://') && !item.url.includes('rsshub.app'))).toBe(true)
  })

  it('keeps Pixelfed posts and tag statuses, and drops sensitive rows', () => {
    const post = { id: '1023659763981603632', content_text: ' Birds ', url: 'https://pixelfed.social/p/arkadiusz/1023659763981603632', created_at: '2026-11-04T18:18:26.000Z' }
    expect(parse('Pixelfed', 'F4')(JSON.stringify([
      post,
      { id: '2', sensitive: true, content_text: 'hidden', url: 'https://pixelfed.social/p/a/2' },
      { id: 'x', content_text: 'bad' },
      { id: '3', content: '<p> Caption </p>', url: 'http://pixelfed.social/p/a/3' },
    ]))).toEqual([
      { id: post.id, title: 'Birds', url: post.url, publishedAt: post.created_at },
      { id: '3', title: 'Caption' },
    ])
    expect(parse('Pixelfed', 'F3')(JSON.stringify({ tags: [{ status: post }, { status: { id: '4' } }, {}] }))).toEqual([
      { id: post.id, title: 'Birds', url: post.url, publishedAt: post.created_at },
    ])
    expect(() => parse('Pixelfed', 'F4')('{}')).toThrow('Invalid Pixelfed posts')
    expect(() => parse('Pixelfed', 'F3')('{"tags":{}}')).toThrow('Invalid Pixelfed tag')
    expect(route('Pixelfed', 'F3').url).not.toBe(route('Pixelfed', 'F4').url)
  })

  it('keeps AngelList reports and blog posts as different documents', () => {
    const documents = JSON.stringify({ result: [
      { _id: '9e62b4e3-7213-4e20-ae46-e00df9fd4fbd', title: ' A PR a Day ', slug: 'a-pr-a-day', publishedAt: '2026-10-29T16:00:00.000Z' },
      { _id: 'not-a-uuid', title: 'Bad', slug: 'bad' },
      { _id: '5b3e13a2-f137-4404-b9bf-5d1c12b6ca84', title: 'Report', slug: '../secret', _updatedAt: '2026-10-23T10:35:17Z' },
    ] })
    expect(parse('AngelList Venture', 'F5')(documents)).toEqual([{
      id: '9e62b4e3-7213-4e20-ae46-e00df9fd4fbd', title: 'A PR a Day', url: 'https://www.angellist.com/blog/a-pr-a-day', publishedAt: '2026-10-29T16:00:00.000Z',
    }])
    expect(route('AngelList Venture', 'F4').url).not.toBe(route('AngelList Venture', 'F5').url)
    expect(route('AngelList Venture', 'F4').url).toContain('report')
    expect(route('AngelList Venture', 'F5').url).toContain('blogPost')
    expect(() => parse('AngelList Venture', 'F5')('{"result":{}}')).toThrow('Invalid AngelList documents')
    expect(route('Glassdoor', 'F5').url).toBe('https://www.glassdoor.com/blog/feed/')
  })
})

describe('b20 input resolvers', () => {
  it('selects a Nostr profile and the accounts that pubkey follows', async () => {
    const adapter = inputSources.get('Nostr')!
    expect(adapter.resolve(pubkey, 'F5')?.href).toBe(`${adapter.fixedOrigin}/v1/profiles/${pubkey}/notes?limit=20`)
    expect(adapter.resolve(pubkey.toUpperCase(), 'F2')?.href).toBe(`${adapter.fixedOrigin}/v1/social/${pubkey}?follows_limit=20&followers_limit=0`)
    expect(adapter.resolve(`npub1${'0'.repeat(58)}`, 'F5')?.pathname).toContain(`/profiles/npub1${'0'.repeat(58)}/`)
    expect(adapter.resolve(`npub1${'b'.repeat(58)}`, 'F5')).toBeUndefined()
    expect(adapter.resolve(pubkey, 'F4')).toBeUndefined()
    const notes = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ events: [
      { id: noteId, kind: 1, content: 'built on nostr', created_at: createdAt },
      { id: 'c'.repeat(64), kind: 1 },
    ] }))
    expect(await adapter.readFixed!(adapter.resolve(pubkey, 'F5')!, notes)).toEqual([{
      id: noteId, title: 'built on nostr', url: `https://njump.me/${noteId}`, publishedAt: new Date(createdAt * 1000).toISOString(),
    }])
    const followed = 'a'.repeat(64)
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ follows: { pubkeys: [followed, 'zz'] } }))
      .mockResolvedValueOnce(Response.json({ profiles: [{ pubkey: followed, name: 'ada' }, { pubkey: 'b'.repeat(64) }] }))
    expect(await adapter.readFixed!(adapter.resolve(pubkey, 'F2')!, fetch)).toEqual([{ id: followed, title: 'ada', url: `https://njump.me/p/${followed}` }])
    expect(fetch).toHaveBeenCalledTimes(2)
    const request = fetch.mock.calls[1]?.[0]
    expect(typeof request === 'string' ? request : request instanceof URL ? request.href : request?.url).toBe('https://api.nostrarchives.com/v1/profiles/metadata')
    const empty = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ follows: { pubkeys: [] } }))
    expect(await adapter.readFixed!(adapter.resolve(pubkey, 'F2')!, empty)).toEqual([])
    expect(empty).toHaveBeenCalledTimes(1)
    await expect(adapter.readFixed!(adapter.resolve(pubkey, 'F5')!, vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('no', { status: 503 })))).rejects.toThrow('Nostr returned HTTP 503')
    await expect(adapter.readFixed!(adapter.resolve(pubkey, 'F2')!, vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({})))).rejects.toThrow('Invalid Nostr follows')
    await expect(adapter.readFixed!(adapter.resolve(pubkey, 'F5')!, vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ events: {} })))).rejects.toThrow('Invalid Nostr profile notes')
  })

  it('selects a Pixelfed account atom feed', () => {
    const adapter = inputSources.get('Pixelfed')!
    expect(adapter.resolve('dansup', 'F5')?.href).toBe('https://pixelfed.social/users/dansup.atom')
    expect(adapter.resolve('photo.user', 'F5')?.href).toBe('https://pixelfed.social/users/photo.user.atom')
    expect(adapter.resolve('../dansup', 'F5')).toBeUndefined()
    expect(adapter.resolve('bad name', 'F5')).toBeUndefined()
    expect(adapter.resolve('dansup', 'F2')).toBeUndefined()
    expect(adapter.resolve('dansup', 'F4')).toBeUndefined()
  })
})
