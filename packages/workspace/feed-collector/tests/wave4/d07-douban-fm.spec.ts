import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { doubanFmPlaylistDetail } from '../../src/platform-batches/wave4/d07-douban-fm.ts'

function requestBody(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON text request body')
  const value: unknown = JSON.parse(init.body)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON request object')
  return value as Record<string, unknown>
}

it('retains published playlists from the selected Douban FM creator and opens the matching native description', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'readInput', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
  const actor = '4294967954'
  const id = '8589934963'
  const actorUrl = `https://doubanfm.kuwo.cn/m/user.html?idType=1&id=${actor}`
  const itemUrl = `https://doubanfm.kuwo.cn/m/playlist.html?id=${id}`
  const detail = (playlistId: string) => ({ code: 0, detail: { code: 0, data: {
    songlist: { header: { id: Number(playlistId), status: 0, desc: '发布者的歌单说明' } },
  } } })
  let returnedActor = actor
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    expect(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).toBe('https://u6.kuwo.cn/cgi-bin/musicu.fcg')
    const query = requestBody(init)
    if (query.detail) {
      expect(query.detail).toMatchObject({ method: 'QueryPlaylistDetailEx', param: { id: Number(id), lastIndex: 0 } })
      return Response.json(detail(id))
    }
    expect(query.info).toMatchObject({ method: 'GuestBasicInfo', param: { id: actor, idType: 1 } })
    expect(query.playlist).toMatchObject({ method: 'ReadPlayListAssets', param: { uin: Number(actor), startIndex: 0 } })
    return Response.json({
      code: 0, info: { code: 0, data: { uin: returnedActor } }, playlist: { code: 0, data: { plOverview: [
        { id: 8589934964, title: '其他用户的歌单', createUin: 4294967982 },
        { id: Number(id), title: '选定作者的歌单', createUin: Number(actor), timestamp: 1665716996 },
      ] } },
    })
  })
  vi.stubGlobal('fetch', fetcher)
  try {
    const source = feeds.catalog().find(row => row.name === '豆瓣FM')
    if (!source) throw new Error('Missing Douban FM source')
    const snapshot = await feeds.readInput(source.id, 'F5', actorUrl)
    expect(snapshot).toMatchObject({ status: 'ok', items: [{ id, title: '选定作者的歌单', url: itemUrl }] })
    const ref = snapshot.status === 'ok' && snapshot.items[0]?.ref
    if (!ref) throw new Error('Missing retained Douban FM item')
    expect(await feeds.search({ source: source.id, flow: 'F5', query: '选定作者', mode: 'collected' }))
      .toMatchObject({ status: 'ok', items: [{ ref }] })
    expect(await feeds.readItem(ref)).toMatchObject({ status: 'ok', hit: { ref, item: { id } },
      content: { kind: 'summary', origin: 'native', text: '发布者的歌单说明' } })
    expect(doubanFmPlaylistDetail.parse(JSON.stringify(detail('8589934964')), { id, url: itemUrl, title: '选定作者的歌单' })).toBeUndefined()
    returnedActor = '4294967982'
    await expect(feeds.readInput(source.id, 'F5', actorUrl)).resolves.toEqual({ status: 'failed' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
