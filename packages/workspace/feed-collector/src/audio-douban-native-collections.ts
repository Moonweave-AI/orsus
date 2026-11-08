/** Native Douban listening queue, followed updates and saved-song membership. */
import { z } from 'zod'
import { FeedAccountError } from './account-errors.ts'
import type { DoubanNativeGrant, DoubanNativeProtocol } from './audio-douban-native-protocol.ts'
import type { ParsedFeedItem } from './types.ts'

const songId = z.number().int().positive()
const songType = z.number().int().nonnegative()
const songSchema = z.object({ id: songId, type: songType, name: z.string().trim().min(1),
  singer: z.array(z.object({ name: z.string() })), album: z.object({ name: z.string() }) })
type Song = z.infer<typeof songSchema>
function item(song: Song): ParsedFeedItem {
  const summary = [song.singer.map(singer => singer.name).filter(Boolean).join('、'), song.album.name].filter(Boolean).join('\n')
  return { id: `${song.type}:${song.id}`, title: song.name, ...(summary && { summary }) }
}

/** Read native saved membership, the current personalized queue or the current followed-update page.
 * @param protocol - Native RPC transport.
 * @param flow - Private native collection.
 * @param grant - Verified account credentials.
 * @param signal - Cancellation and request deadline.
 * @returns Ordered native records. Missing membership, metadata or duplicate identities reject the whole result.
 */
export async function readDoubanNativeCollection(protocol: DoubanNativeProtocol, flow: 'F1' | 'F2' | 'F6', grant: DoubanNativeGrant,
  signal: AbortSignal): Promise<readonly ParsedFeedItem[]> {
  if (flow === 'F2') return readFollowedUpdates(protocol, grant, signal)
  if (flow === 'F1') {
    const raw = await protocol.rpc('fm.fmRadio.FmRadioSvr', 'ListRadioSong', { id: 101 }, grant, signal)
    const parsed = z.object({ songList: z.array(z.object({ songInfo: songSchema })), radioName: z.string().min(1) }).safeParse(raw)
    if (!parsed.success) throw new FeedAccountError('protocol')
    const songs = parsed.data.songList.map(row => row.songInfo)
    if (new Set(songs.map(song => `${song.type}:${song.id}`)).size !== songs.length) throw new FeedAccountError('protocol')
    return songs.map(item)
  }
  const raw = await protocol.rpc('fm.mooFav.MooFavService', 'ListFavId', { bizType: 1, uin: grant.musicid }, grant, signal)
  const parsed = z.object({ idList: z.array(songId).nullable().transform(value => value ?? []),
    exSongTypeList: z.array(songType).nullable().transform(value => value ?? []) }).safeParse(raw)
  if (!parsed.success || parsed.data.idList.length !== parsed.data.exSongTypeList.length) throw new FeedAccountError('protocol')
  const ids = parsed.data.idList, types = parsed.data.exSongTypeList
  const order = ids.map((id, index) => `${types[index]}:${id}`)
  if (new Set(order).size !== order.length) throw new FeedAccountError('protocol')
  const found = new Map<string, Song>()
  // The native CgiGetTrackInfo consumer groups requests into at most 400 IDs.
  for (let start = 0; start < ids.length; start += 400) {
    const data = await protocol.rpc('fm.fmRuleCtrl.FmRuleCtrl', 'CgiGetTrackInfo', { ids: ids.slice(start, start + 400), types: types.slice(start, start + 400) }, grant, signal)
    const tracks = z.object({ tracks: z.array(songSchema) }).safeParse(data)
    if (!tracks.success) throw new FeedAccountError('protocol')
    const expected = new Set(order.slice(start, start + 400))
    for (const song of tracks.data.tracks) {
      const key = `${song.type}:${song.id}`
      if (!expected.has(key) || found.has(key)) throw new FeedAccountError('protocol')
      found.set(key, song)
    }
    if (tracks.data.tracks.length !== expected.size) throw new FeedAccountError('protocol')
  }
  return order.map((key) => {
    const song = found.get(key)
    if (!song) throw new FeedAccountError('protocol')
    return item(song)
  })
}

const named = z.object({ name: z.string() })
const followedItem = z.object({
  feedId: songId, content: z.string(), pubUser: z.object({ uin: z.string(), nick: z.string() }),
  topicName: z.string().optional(),
  track: z.object({ track: named }).nullish(), songList: z.object({ header: named }).nullish(),
  album: named.nullish(), columnItem: z.object({ title: z.string() }).nullish(),
  mvInfo: z.object({ title: z.string() }).nullish(),
})

async function readFollowedUpdates(protocol: DoubanNativeProtocol, grant: DoubanNativeGrant,
  signal: AbortSignal): Promise<readonly ParsedFeedItem[]> {
  // FollowingFeedListViewModel requests its initial NEW page with BizType.Feed (20).
  const raw = await protocol.rpc('fm.mooTopic.mooTopicServer', 'ListFollowedFeeds',
    { uin: null, num: 10, cursor: '', bizType: 20, direction: 0 }, grant, signal)
  const parsed = z.object({ hasMore: z.number().int().nonnegative(), newCursor: z.string(), oldCursor: z.string(),
    vecItem: z.array(followedItem) }).safeParse(raw)
  if (!parsed.success) throw new FeedAccountError('protocol')
  const seen = new Set<number>()
  return parsed.data.vecItem.map((feed) => {
    if (seen.has(feed.feedId)) throw new FeedAccountError('protocol')
    seen.add(feed.feedId)
    const content = feed.content.trim()
    const attachment = [feed.track?.track.name, feed.songList?.header.name, feed.album?.name,
      feed.columnItem?.title, feed.mvInfo?.title].filter((value): value is string => Boolean(value?.trim())).join('、')
    const title = content || attachment || feed.topicName?.trim()
    if (!title) throw new FeedAccountError('protocol')
    const summary = [feed.pubUser.nick.trim(), content, attachment].filter(Boolean).join('\n')
    return { id: `feed:${feed.feedId}`, title, ...(summary && { summary }) }
  })
}
