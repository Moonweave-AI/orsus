import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { getInputAdapter } from '../src/input-routes.ts'
import { nostrFollowing, nostrNativeDetail, nostrNativeSearch } from '../src/routes/nostr-native.ts'

function note(content: string, tags: string[][] = [], pubkey = 'a'.repeat(64), kind = 1) {
  const created_at = 1793962638
  const id = createHash('sha256').update(JSON.stringify([0, pubkey, created_at, kind, tags, content])).digest('hex')
  return { id, pubkey, created_at, kind, tags, content }
}

it('searches only public notes and reads the exact unchanged event ID', () => {
  const query = nostrNativeSearch.resolve('flower & rain')
  expect(query.pathname).toBe('/v1/events')
  expect(query.searchParams.get('kind')).toBe('1')
  expect(query.searchParams.get('search')).toBe('flower & rain')
  const post = note('A flower in the rain')
  const matches = nostrNativeSearch.parse(JSON.stringify({ events: [
    post, { ...post, content: 'Replaced' }, note('Do not preview', [['content-warning', 'Warning']]), { ...post, kind: 4 },
  ] }))
  expect(matches).toEqual([{ id: post.id, title: post.content, url: `https://njump.me/${post.id}`, publishedAt: new Date(post.created_at * 1000).toISOString() }])
  const hit = matches[0]!
  expect(nostrNativeDetail.resolve(hit, 'F3')?.pathname).toBe(`/v1/events/${post.id}`)
  expect(nostrNativeDetail.resolve({ ...hit, url: 'https://foreign.example' }, 'F3')).toBeUndefined()
  expect(nostrNativeDetail.parse(JSON.stringify(post), hit)).toEqual({ text: post.content, format: 'text' })
  expect(nostrNativeDetail.parse(JSON.stringify(note('Different note')), hit)).toBeUndefined()
})

it('reads the native Following order for the selected NIP-02 public key', async () => {
  const owner = '82341f882b6eabcd2ba7f1ef90aad961cf074af15b9ef44a09f9d2a8fbfbe6a2'
  const npub = 'npub1sg6plzptd64u62a878hep2kev88swjh3tw00gjsfl8f237lmu63q0uf63m'
  const followed = 'a'.repeat(64)
  const outsider = 'b'.repeat(64)
  const selected = nostrFollowing.resolve(npub, 'F2')!
  expect(getInputAdapter('Nostr', 'F2')).toBe(nostrFollowing)
  expect(selected.searchParams.get('pubkey')).toBe(owner)
  expect(nostrFollowing.resolve(npub.replace(/m$/, 'q'), 'F2')).toBeUndefined()
  expect(nostrFollowing.resolve(`nsec1${npub.slice(5)}`, 'F2')).toBeUndefined()
  const list = note('', [['p', followed]], owner, 3)
  const first = note('First note')
  const second = note('Second note')
  const contextOnly = note('Context note')
  const foreign = note('Foreign note', [], outsider)
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([list, note('', [['p', outsider]], outsider, 3)]))
    .mockResolvedValueOnce(Response.json([contextOnly, first, foreign, second, {
      kind: 10000113, content: JSON.stringify({ elements: [second.id, foreign.id, first.id, second.id] }),
    }]))
  const items = await nostrFollowing.readFixed!(selected, fetcher)
  expect(items.map(item => item.id)).toEqual([second.id, first.id])
  expect(items[0]?.content).toEqual({ text: second.content, format: 'text' })
  expect(nostrNativeDetail.resolve(items[0]!, 'F2')?.pathname).toBe(`/v1/events/${second.id}`)
  expect(fetcher.mock.calls.map(([url, options]) => {
    if (typeof options?.body !== 'string') throw new Error('Expected Nostr JSON request body')
    const body: unknown = JSON.parse(options.body)
    return [url, body]
  })).toEqual([
    ['https://cache2.primal.net/api', ['contact_list', { pubkey: owner, extended_response: false }]],
    ['https://cache2.primal.net/api', ['feed', { pubkey: owner, notes: 'follows', kinds: [1], include_replies: false, limit: 20 }]],
  ])
  const wrong = vi.fn<typeof fetch>().mockResolvedValue(Response.json([{ ...list, tags: [['p', outsider]] }]))
  await expect(nostrFollowing.readFixed!(selected, wrong)).rejects.toThrow('Nostr Follow List unavailable')
  expect(wrong).toHaveBeenCalledTimes(1)
  const noOrder = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([list])).mockResolvedValueOnce(Response.json([first]))
  await expect(nostrFollowing.readFixed!(selected, noOrder)).rejects.toThrow('Nostr Following order unavailable')
})
