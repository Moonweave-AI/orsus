import { createCipheriv, createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { FeedAccountError } from '../src/account-errors.ts'
import { readKugouNativeFeed } from '../src/kugou-native-feeds.ts'
import type { KugouNativeSession } from '../src/kugou-native-protocol.ts'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object')
  return value as Record<string, unknown>
}

function parsedObject(text: string): Record<string, unknown> {
  return object(JSON.parse(text))
}

function requestBody(body: BodyInit | null | undefined): string {
  if (typeof body !== 'string') throw new Error('Expected a string request body')
  return body
}

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

vi.mock('node:crypto', async importOriginal => ({ ...await importOriginal<typeof import('node:crypto')>(), randomInt: () => 0 }))

const session: KugouNativeSession = { userId: '42', token: 'fixture', device: { guid: 'test-guid', mid: '123456', dfid: '-' } }
const signal = new AbortController().signal
const limits = { maxItems: 30, maxBytes: 2_097_152, maxInputReads: 2 }

function encrypted(value: unknown): Response {
  const hash = createHash('md5').update('000000').digest('hex')
  const cipher = createCipheriv('aes-128-cbc', Buffer.from(hash.slice(0, 16)), Buffer.from(hash.slice(16)))
  return new Response(Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]))
}

function emptySocialRoster(): Response {
  return Response.json({ status: 1, data: { total: 0, lists: [] } })
}

describe('KuGou native feeds', () => {
  it('reads an encrypted followed-singer snapshot and rejects a non-full response', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(encrypted({ status: 1, error_code: 0, need_update: 1, version: 37, data: { singerlist: [{ id: 7, name: '歌手' }] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { songs: [{ album_audio_id: 9, audio_name: '新歌', publish_date: '2026-10-26', album_id: 0, audio_info: { hash: '0495A4A1D19F0E7B8F48118A8C5C6754' }, authors: [{ base: { author_id: 7 } }] }] } }))
      .mockResolvedValueOnce(emptySocialRoster())
      .mockResolvedValueOnce(encrypted({ status: 1, error_code: 0, need_update: 0, version: 37 }))
    await expect(readKugouNativeFeed('F2', session, fetcher, signal, limits)).resolves.toEqual([{ id: '9', title: '新歌', summary: '歌手', publishedAt: '2026-10-26', url: 'https://www.kugou.com/song/#hash=0495A4A1D19F0E7B8F48118A8C5C6754' }])
    await expect(readKugouNativeFeed('F2', session, fetcher, signal, limits)).rejects.toMatchObject({ code: 'protocol' })
    expect(new URL(requestUrl(fetcher.mock.calls[0]?.[0])).pathname).toBe('/v1/get_singerlist')
    const releases = new URL(requestUrl(fetcher.mock.calls[1]?.[0]))
    expect(releases.pathname).toBe('/openapi/kmr/v2/audio_group/author')
    expect(releases.searchParams.get('author_id')).toBe('7')
    expect(releases.searchParams.get('sort')).toBe('2')
    expect(releases.searchParams.has('token')).toBe(false)
  })

  it('applies the host item limit to each singer and the final snapshot', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(encrypted({ status: 1, error_code: 0, need_update: 1, version: 37, data: { singerlist: [{ id: 7, name: '歌手' }] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { songs: [
        { album_audio_id: 9, audio_name: '新歌', authors: [{ base: { author_id: 7 } }] },
      ] } }))
      .mockResolvedValueOnce(emptySocialRoster())
    await expect(readKugouNativeFeed('F2', session, fetcher, signal, { ...limits, maxItems: 1 })).resolves.toHaveLength(1)
    expect(new URL(requestUrl(fetcher.mock.calls[1]?.[0])).searchParams.get('pagesize')).toBe('1')
  })

  it('reads every followed singer in bounded batches and merges releases in roster order', async () => {
    const control = new AbortController()
    const singers = [7, 8, 9]
    const started: number[] = []
    const twoStarted = Promise.withResolvers<undefined>()
    const threeStarted = Promise.withResolvers<undefined>()
    const releases = new Map(singers.map(id => [id, Promise.withResolvers<Response>()]))
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(requestUrl(input))
      if (url.pathname === '/v1/get_singerlist') {
        return encrypted({ status: 1, error_code: 0, need_update: 1, version: 37,
          data: { singerlist: singers.map(id => ({ id, name: `Singer ${id}` })) } })
      }
      if (url.pathname === '/v4/follow_list') return emptySocialRoster()
      const id = Number(url.searchParams.get('author_id'))
      const reply = releases.get(id)
      if (!reply) throw new Error('Unexpected singer')
      const cancel = () => {
        const reason: unknown = init?.signal?.reason
        reply.reject(reason instanceof Error ? reason : new Error('Release read aborted', { cause: reason }))
      }
      init?.signal?.addEventListener('abort', cancel, { once: true })
      started.push(id)
      if (started.length === 2) twoStarted.resolve(undefined)
      if (started.length === 3) threeStarted.resolve(undefined)
      return reply.promise.finally(() => init?.signal?.removeEventListener('abort', cancel))
    })
    const result = readKugouNativeFeed('F2', session, fetcher, AbortSignal.any([control.signal, AbortSignal.timeout(3000)]), { ...limits, maxItems: 2 })
    const settled = Promise.allSettled([result])
    function reply(singer: number, id: number, title: string, date: string) {
      releases.get(singer)?.resolve(Response.json({ status: 1, error_code: 0, data: { songs: [{
        album_audio_id: id, audio_name: title, publish_date: date, authors: [{ base: { author_id: singer } }],
      }] } }))
    }
    try {
      await Promise.race([twoStarted.promise, result])
      expect(started).toEqual([7, 8])
      reply(8, 10, 'Duplicate from second artist', '2026-11-01')
      reply(7, 10, 'Release from first artist', '2026-11-01')
      await Promise.race([threeStarted.promise, result])
      expect(started).toEqual([7, 8, 9])
      reply(9, 11, 'Newest release from third artist', '2026-11-02')
      await expect(result).resolves.toMatchObject([{ id: '11', title: 'Newest release from third artist' },
        { id: '10', title: 'Release from first artist', summary: 'Singer 7' }])
    } finally {
      control.abort()
      await settled
    }
  })

  it('aborts active release reads and never starts another batch after cancellation', async () => {
    const control = new AbortController()
    const twoStarted = Promise.withResolvers<undefined>()
    const started: number[] = [], aborted: number[] = []
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(requestUrl(input))
      if (url.pathname === '/v1/get_singerlist') {
        return encrypted({ status: 1, error_code: 0, need_update: 1, version: 37,
          data: { singerlist: [7, 8, 9].map(id => ({ id, name: `Singer ${id}` })) } })
      }
      const id = Number(url.searchParams.get('author_id'))
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { aborted.push(id); const reason: unknown = init.signal?.reason; reject(reason instanceof Error ? reason : new Error('Release read aborted', { cause: reason })) }, { once: true })
        started.push(id)
        if (started.length === 2) twoStarted.resolve(undefined)
      })
    })
    const result = readKugouNativeFeed('F2', session, fetcher, AbortSignal.any([control.signal, AbortSignal.timeout(3000)]), limits)
    const reason = new Error('Owner cancelled collection')
    const outcome = result.then(() => undefined, (error: unknown) => error)
    try {
      await Promise.race([twoStarted.promise, outcome])
      expect(started).toEqual([7, 8])
      control.abort(reason)
      expect(await outcome).toBe(reason)
      expect(started).toEqual([7, 8])
      expect(aborted).toEqual([7, 8])
    } finally {
      control.abort(reason)
      await outcome
    }
  })

  it('rejects a release attributed to a different singer', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(encrypted({ status: 1, error_code: 0, need_update: 1, version: 37, data: { singerlist: [{ id: 7, name: '歌手' }] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { songs: [{ album_audio_id: 9, audio_name: '别人的歌', authors: [{ base: { author_id: 8 } }] }] } }))
    await expect(readKugouNativeFeed('F2', session, fetcher, signal, limits)).rejects.toMatchObject({ code: 'protocol' })
  })

  it('rejects an incomplete followed-singer roster before reading releases', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(encrypted({ status: 1, error_code: 0, need_update: 1, version: 37,
      data: { has_more: 1, singerlist: [{ id: 7, name: '歌手' }] } }))
    await expect(readKugouNativeFeed('F2', session, fetcher, signal, limits)).rejects.toMatchObject({ code: 'protocol' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('joins social posts against all roster pages and retains native long IDs across activity pages', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(encrypted({ status: 1, error_code: 0, need_update: 1, version: 37, data: { singerlist: [] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, data: { total: 3, lists: [{ userid: 20 }, { userid: 0, singerid: 24 }] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, data: { total: 3, lists: [{ userid: 21 }] } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 1, errcode: 0, data: {
        min_fid: '9007199254740993', list: [
          { user_id: 40, fileid: 4, user_name: 'Unfollowed', content: 'Do not retain' },
          { user_id: 20, fileid: 3, user_name: 'Followed', content: 'Suggested', good_feed: 1 },
        ],
      } }).replace('"9007199254740993"', '9007199254740993')))
      .mockResolvedValueOnce(Response.json({ status: 1, data: { min_fid: '9007199254740994', list: [] } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 1, data: {
        min_fid: 0, list: [{ user_id: 21, fileid: '9007199254740995', user_name: 'Followed on page two',
          content: '更新内容', addtime: 1760000000 }],
      } }).replace('"9007199254740995"', '9007199254740995')))
    await expect(readKugouNativeFeed('F2', session, fetcher, signal, { ...limits, maxItems: 2 })).resolves.toEqual([{
      id: 'activity:21:9007199254740995', title: '更新内容', summary: 'Followed on page two',
      publishedAt: '2025-10-09T08:53:20.000Z', content: { format: 'text', text: '更新内容' },
    }])
    expect(JSON.parse(requestBody(fetcher.mock.calls[2]?.[1]?.body))).toMatchObject({ userid: 42, page: 2, pagesize: 2 })
    expect(new URL(requestUrl(fetcher.mock.calls[3]?.[0])).searchParams.get('fid')).toBe('0')
    expect(new URL(requestUrl(fetcher.mock.calls[4]?.[0])).searchParams.get('fid')).toBe('9007199254740993')
    expect(new URL(requestUrl(fetcher.mock.calls[5]?.[0])).searchParams.get('fid')).toBe('9007199254740994')
  })

  it('stops the snapshot when the social roster repeats a page', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(encrypted({ status: 1, error_code: 0, need_update: 1, version: 37, data: { singerlist: [] } }))
      .mockImplementation(async () => Response.json({ status: 1, data: { total: 2, lists: [{ userid: 20 }] } }))
    await expect(readKugouNativeFeed('F2', session, fetcher, signal, { ...limits, maxItems: 1 })).rejects.toMatchObject({ code: 'protocol' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('paginates history, merges later device deletion, and rejects a different account', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { userid: '42', has_more: 1, bp: 'next', songs: [
        { mxid: 10, op: 1, ot: 1700000000, pc: 1, info: { mixsongid: 10, name: '第一首' } },
        { mxid: 11, op: 1, ot: 1700000001, pc: 1, info: { mixsongid: 11, name: '删除歌曲' }, osrs: { 27: { op: 0, ot: 1700000002, pc: 2 } } },
      ] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { userid: '42', has_more: 0, songs: [
        { mxid: 12, op: 1, ot: 1700000003, pc: 1, info: { mixsongid: 12, name: '第二首' } },
      ] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: [{ base: { album_audio_id: 12, album_id: 0 }, audio_info: { hash: '0495A4A1D19F0E7B8F48118A8C5C6754' } }] }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { userid: '43', has_more: 0, songs: [] } }))
    await expect(readKugouNativeFeed('F6', session, fetcher, signal, limits)).resolves.toEqual([
      { id: '12', title: '第二首', summary: '收听历史', publishedAt: '2023-11-14T22:13:23.000Z', url: 'https://www.kugou.com/song/#hash=0495A4A1D19F0E7B8F48118A8C5C6754' },
      { id: '10', title: '第一首', summary: '收听历史', publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
    expect(parsedObject(requestBody(fetcher.mock.calls[1]?.[1]?.body)).bp).toBe('next')
    expect(parsedObject(requestBody(fetcher.mock.calls[2]?.[1]?.body)).data).toEqual([{ entity_id: 12 }, { entity_id: 10 }])
    await expect(readKugouNativeFeed('F6', session, fetcher, signal, limits)).rejects.toBeInstanceOf(FeedAccountError)
  })

  it('rejects detail metadata for an unrelated history song', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { userid: '42', has_more: 0, songs: [
        { mxid: 10, op: 1, ot: 1700000000, pc: 1, info: { mixsongid: 10, name: '第一首' } },
      ] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: [
        { base: { album_audio_id: 11 }, audio_info: { hash: '0495A4A1D19F0E7B8F48118A8C5C6754' } },
      ] }))
    await expect(readKugouNativeFeed('F6', session, fetcher, signal, limits)).rejects.toMatchObject({ code: 'protocol' })
  })

  it('rejects responses exceeding the host byte limit', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ status: 1, error_code: 0,
      data: { userid: '42', has_more: 0, songs: [], padding: 'x'.repeat(2048) } }))
    await expect(readKugouNativeFeed('F6', session, fetcher, signal, { ...limits, maxItems: 1, maxBytes: 1024 })).rejects.toThrow()
  })

  it('treats an expired session as reconnect-required and repeated cursors as protocol errors', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ status: 0, error_code: 20017 }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { userid: '42', has_more: 1, bp: 'x', songs: [] } }))
      .mockResolvedValueOnce(Response.json({ status: 1, error_code: 0, data: { userid: '42', has_more: 1, bp: 'x', songs: [] } }))
    await expect(readKugouNativeFeed('F6', session, fetcher, signal, limits)).rejects.toMatchObject({ code: 'reconnect-required' })
    await expect(readKugouNativeFeed('F6', session, fetcher, signal, limits)).rejects.toMatchObject({ code: 'protocol' })
  })
})
